//! Refine a working private spend. The history graph is local to this
//! decision. The transaction builder remains the authority on feasibility.
use super::{
    Assets, Class, Histories, Origin, ProtocolParameters, Purpose, Result, UNKNOWN_CLASS,
    UtxoResponse, eligible_inputs, holds_tokens, lovelace_of, minimum_deposit, ordered_inputs,
    same_utxo,
};
use std::collections::{BTreeMap, BTreeSet};

const MAX_CHOICES: usize = 4096;
const MAX_BUILDS: usize = 6;

#[derive(Default)]
struct Component {
    sources: u128,
    labels: u128,
    accounts: u128,
    has_public_account: bool,
    boxes: u128,
    lovelace: u128,
}

struct Graph {
    root: Vec<usize>,
    components: Vec<Component>,
    session: Option<usize>,
}

fn find(parent: &mut [usize], mut i: usize) -> usize {
    while parent[i] != i {
        parent[i] = parent[parent[i]];
        i = parent[i];
    }
    i
}

impl Graph {
    // A, A+B and B+C are already one history, even if the middle
    // outpoint isn't used. Counting the three IDs independently invents
    // links. The caller still reports the original classes for review.
    fn new(available: &[UtxoResponse], classes: &[Class], purpose: &Purpose) -> Self {
        let n = available.len();
        let mut parent: Vec<_> = (0..=n).collect();
        let own = match purpose {
            Purpose::Fund { session: Some(id) } => Some(id.as_str()),
            _ => None,
        };
        let mut seen = BTreeMap::new();
        if let Some(part) = own {
            seen.insert((part, None), n);
        }
        for (i, class) in classes.iter().enumerate() {
            for part in class.id.split('+') {
                let part = if part == "public" { "public:0" } else { part };
                // Change can retain a bare "unknown" after a spend with no
                // history. It says nothing about another transaction's
                // change. A specific "unknown:<tx>" still names a source.
                let scope = (part == UNKNOWN_CLASS).then_some(available[i].tx_hash.as_str());
                let j = *seen.entry((part, scope)).or_insert(i);
                let a = find(&mut parent, i);
                let b = find(&mut parent, j);
                parent[a] = b;
            }
        }
        let root: Vec<_> = (0..=n).map(|i| find(&mut parent, i)).collect();
        let mut components: Vec<_> = (0..=n).map(|_| Component::default()).collect();
        for ((part, _), i) in seen {
            let g = &mut components[root[i]];
            g.labels += 1;
            // Change is an observable event, not an additional payer.
            g.sources += u128::from(!part.starts_with("change:"));
            g.has_public_account |= part.starts_with("public:");
            g.accounts += u128::from(
                part.starts_with("public:")
                    || part.starts_with("session:")
                    || part.starts_with("elsewhere:"),
            );
            g.boxes += u128::from(part.starts_with("box:"));
        }
        for (i, u) in available.iter().enumerate() {
            components[root[i]].lovelace += u128::from(lovelace_of(u));
        }
        let session = own.map(|_| root[n]);
        Self {
            root,
            components,
            session,
        }
    }

    fn score(&self, ids: &[usize]) -> Score {
        let mut touched = Vec::with_capacity(ids.len() + 1);
        let mut sources = 0;
        let mut labels = 0;
        let mut boxes = 0;
        if let Some(i) = self.session {
            let c = &self.components[i];
            touched.push(i);
            sources = c.sources;
            labels = c.labels;
            boxes = c.boxes;
        }
        let mut score = Score::default();
        for &id in ids {
            let i = self.root[id];
            if touched.contains(&i) {
                continue;
            }
            touched.push(i);
            let c = &self.components[i];
            score.pairs += sources * c.sources;
            score.links += (labels + 1) * c.labels;
            score.accounts += c.accounts;
            score.box_links += boxes * c.labels + (labels - boxes) * c.boxes;
            score.boxes += c.boxes;
            sources += c.sources;
            labels += c.labels;
            boxes += c.boxes;
        }
        if let [only] = touched.as_slice() {
            score.balance = Balance::Single(self.components[*only].lovelace);
        }
        score
    }
}

// At equal exposure keep one history together, smallest sufficient first.
// A merge never beats a single history on balance alone, and we don't
// compare the balances of competing merges.
#[derive(Default, Copy, Clone, PartialEq, Eq, PartialOrd, Ord)]
enum Balance {
    Single(u128),
    #[default]
    Multiple,
}

#[derive(Default, Copy, Clone, PartialEq, Eq, PartialOrd, Ord)]
struct Score {
    pairs: u128,
    links: u128,
    accounts: u128,
    box_links: u128,
    boxes: u128,
    token_inputs: usize,
    balance: Balance,
}

impl Score {
    fn improves(self, old: Self) -> bool {
        self.pairs <= old.pairs
            && self.links <= old.links
            && self.accounts <= old.accounts
            && self.box_links <= old.box_links
            && self.boxes <= old.boxes
            && self.token_inputs <= old.token_inputs
            && self < old
    }
}

/// Only the ordinary private builders call this. Keep the already built
/// spend intact until a strictly better selection builds at no higher
/// estimated fee. Never retry an unsuccessful original transaction here.
pub(super) fn select<T>(
    params: &ProtocolParameters,
    available: &[UtxoResponse],
    needed: &Assets,
    floor: u64,
    h: &Histories,
    mut build: impl FnMut(&[UtxoResponse]) -> Result<(T, u64)>,
) -> Result<T> {
    let eligible = eligible_inputs(params, available, needed)?;
    let coins = &eligible.coins;
    if h.blind(coins) {
        return ordered_inputs(params, &eligible, needed, floor, h, |us| {
            build(us).map(|(t, _)| t)
        });
    }
    let (original, fee, inputs) = ordered_inputs(params, &eligible, needed, floor, h, |us| {
        let (tx, cost) = build(us)?;
        Ok((tx, cost, us.to_vec()))
    })?;
    // The box rule specifies the companion inputs too (box_rank).
    // Keep that entire spend, even if a smaller set could also pay.
    if inputs.iter().any(|u| h.tier_of(u) == 2) {
        return Ok(original);
    }
    let classes: Vec<_> = coins.iter().map(|u| h.class_of(u)).collect();
    let original_ids: Option<Vec<_>> = inputs
        .iter()
        .map(|u| coins.iter().position(|v| same_utxo(u, v)))
        .collect();
    let Some(original_ids) = original_ids else {
        return Ok(original);
    };
    let mut outpoints = BTreeSet::new();
    if coins
        .iter()
        .any(|u| !outpoints.insert((&u.tx_hash, u.tx_index)))
    {
        return Ok(original);
    }
    // Hold unclassified money and a token send's token inputs fixed.
    // Other spends may leave an incidental bundle
    // behind but can never pick up a new one.
    // For the other inputs, spend at most the original number of each
    // origin and purpose rank, including a top-up's own session.
    let role = |i: usize| (classes[i].origin, h.purpose.rank(&classes[i]));
    let movable = |i: usize| {
        (!holds_tokens(&coins[i]) || (needed.is_empty() && original_ids.contains(&i)))
            && !matches!(
                classes[i].origin,
                Origin::Lovejoin | Origin::Mixed | Origin::Unknown
            )
    };
    let (slots, fixed): (Vec<_>, Vec<_>) = original_ids.iter().copied().partition(|&i| movable(i));
    if slots.is_empty() {
        return Ok(original);
    }
    let mut pool: Vec<_> = (0..coins.len())
        .filter(|&i| movable(i) && slots.iter().any(|&j| role(i) == role(j)))
        .collect();
    if pool.len() == slots.len() && slots.len() == 1 {
        return Ok(original);
    }
    let graph = Graph::new(coins, &classes, &h.purpose);
    // A destination or the collateral can already tie this spend to a
    // public account. We don't know which one here. Swapping one account
    // for another can link them even when the account count stays equal.
    pool.retain(|&i| {
        let root = graph.root[i];
        !graph.components[root].has_public_account
            || original_ids.iter().any(|&j| graph.root[j] == root)
    });
    let score = |ids: &[usize]| Score {
        token_inputs: ids.iter().filter(|&&i| holds_tokens(&coins[i])).count(),
        ..graph.score(ids)
    };
    let old = score(&original_ids);
    let ties = h.ties(&inputs);
    let minimum = u128::from(floor)
        + u128::from(params.min_fee_b)
        + u128::from(minimum_deposit(params, &Assets::new()).unwrap_or(0));
    let mut best = Vec::new();
    let mut offer = |ids: &[usize]| {
        if ids.is_empty() {
            return;
        }
        let held = ids
            .iter()
            .map(|&i| u128::from(lovelace_of(&coins[i])))
            .sum::<u128>();
        if held < minimum {
            return;
        }
        let score = score(ids);
        if !score.improves(old) {
            return;
        }
        let key = (score, held, ids.to_vec());
        let pos = best.partition_point(|k| k < &key);
        // Ineligible choices mustn't crowd eligible ones out of the six
        // drafts. In particular, connected histories can still have
        // different classes on the review screen.
        if pos < MAX_BUILDS && h.ties_among(ids.iter().map(|&i| classes[i].id.as_str())) <= ties {
            best.insert(pos, key);
            best.truncate(MAX_BUILDS);
        }
    };
    // Enumerate small pools. For a fragmented balance, try removals and
    // one-for-one exchanges without growing the number of builder calls.
    if pool.len() <= MAX_CHOICES.ilog2() as usize {
        for mask in 0usize..1 << pool.len() {
            if mask.count_ones() as usize > slots.len() {
                continue;
            }
            let mut free = slots.clone();
            let mut ids = fixed.clone();
            let fits = pool
                .iter()
                .enumerate()
                .filter(|(j, _)| mask & (1 << j) != 0)
                .all(|(_, &i)| {
                    if let Some(j) = free.iter().position(|&other| role(i) == role(other)) {
                        free.swap_remove(j);
                        ids.push(i);
                        true
                    } else {
                        false
                    }
                });
            if fits {
                offer(&ids);
            }
        }
    } else {
        let mut left = MAX_CHOICES;
        'outer: for &old_id in &slots {
            if left == 0 {
                break;
            }
            left -= 1;
            let mut ids: Vec<_> = original_ids
                .iter()
                .copied()
                .filter(|&i| i != old_id)
                .collect();
            offer(&ids);
            for &i in &pool {
                if left == 0 {
                    break 'outer;
                }
                left -= 1;
                if role(i) == role(old_id) && !original_ids.contains(&i) {
                    ids.push(i);
                    offer(&ids);
                    ids.pop();
                }
            }
        }
    }
    for (_, _, ids) in best {
        let trial: Vec<_> = ids.into_iter().map(|i| coins[i].clone()).collect();
        if let Ok((better, cost)) = build(&trial)
            && cost <= fee
        {
            return Ok(better);
        }
    }
    Ok(original)
}
