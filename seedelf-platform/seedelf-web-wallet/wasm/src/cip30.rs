//! The dApp connector (CIP-30) for the public account: what a dApp is shown,
//! in CIP-30's encodings, what a dApp's transaction does to the account
//! (read before the user is asked to sign it), and the signing itself, of
//! transactions and of data (CIP-8). The keys stay in this module.
//!
//! Only the public account is ever offered: its payment keys in the range
//! discovery found, and its stake key. The Seedelf key is never used here.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use anyhow::{Result, anyhow, bail};
use pallas_addresses::byron::AddrAttrProperty;
use pallas_addresses::{
    Address, Network as AddressNetwork, ShelleyDelegationPart, ShelleyPaymentPart, StakePayload,
};
use pallas_codec::minicbor::{self, Decoder, Encoder, data::Type};
use pallas_codec::utils::Nullable;
use pallas_crypto::hash::{Hash, Hasher};
use pallas_primitives::{Fragment, Metadatum, PlutusData, StakeCredential, conway};
use seedelf_core::address::wallet_contract;
use seedelf_core::build;
use seedelf_core::cbor::{MAX_DEPTH, check_nesting, within_depth};
use seedelf_core::constants::{VARIANT, get_config};
use seedelf_core::staking::{drep_id, pool_id};
use seedelf_crypto::cardano::{CardanoAccount, Role};
use seedelf_crypto::register::Register;
use seedelf_koios::koios::UtxoResponse;
use serde::{Deserialize, Serialize};

/// Where one of the account's keys sits: 0 the receive chain, 1 change, and
/// the index on it.
#[derive(Deserialize, Serialize, Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct KeyPath {
    pub role: u32,
    pub index: u32,
}

/// A token and a quantity, hex names, the quantity as a decimal string
/// (signed where it's a change).
#[derive(Deserialize, Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Token {
    pub policy_id: String,
    pub asset_name: String,
    pub quantity: String,
}

/// A UTxO as Koios returns it, with only what the connector reads.
#[derive(Deserialize, Clone, Debug)]
pub struct KoiosRow {
    pub tx_hash: String,
    pub tx_index: u64,
    pub address: String,
    pub value: String,
    #[serde(default)]
    pub datum_hash: Option<String>,
    #[serde(default)]
    pub inline_datum: Option<InlineDatum>,
    #[serde(default)]
    pub asset_list: Option<Vec<KoiosAsset>>,
    /// The reference script it carries: a site prices spending it from what it's handed, so it's handed over too
    /// ([`utxo_cbor`]; chunk 51, w2#4). Read in any shape, never a reason to refuse the row ([`script_of_row`]).
    #[serde(default, deserialize_with = "script_of_row")]
    pub reference_script: Option<KoiosScript>,
}

/// A reference script as Koios and the data layer give one, and as the worker keeps it (koios.ts `trimmed`): its
/// hash, its size, its type (`timelock` or `multisig` for a native script, `plutusV1` to `plutusV3`) and its bytes, as
/// the ledger hashes and prices them: a native script's CBOR, or a Plutus script's own bytes (its byte string's
/// content). Both sources give a Plutus script's that way (checked on a real row, 2026-11-18), and no native script's
/// bytes or size at all, only its JSON, which the worker drops.
#[derive(Serialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct KoiosScript {
    pub hash: Option<String>,
    pub size: Option<u64>,
    #[serde(rename = "type")]
    pub kind: Option<String>,
    pub bytes: Option<String>,
}

/// A row's `reference_script`, whatever its shape: null is none, and anything else is a script, each field read where
/// it's what Koios writes there. One in another shape is a script that can't be handed over, as `trimmed` never cuts a
/// script to nothing, never a row refused.
fn script_of_row<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<KoiosScript>, D::Error> {
    let value = Option::<serde_json::Value>::deserialize(d)?;
    Ok(value.map(|v| {
        let text = |key: &str| {
            v.get(key)
                .and_then(serde_json::Value::as_str)
                .map(str::to_string)
        };
        KoiosScript {
            hash: text("hash"),
            size: v.get("size").and_then(serde_json::Value::as_u64),
            kind: text("type"),
            bytes: text("bytes"),
        }
    }))
}

#[derive(Deserialize, Clone, Debug)]
pub struct InlineDatum {
    pub bytes: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct KoiosAsset {
    pub policy_id: String,
    pub asset_name: String,
    pub quantity: String,
}

pub(crate) fn network_flag(network: &str) -> Result<bool> {
    match network {
        "preprod" => Ok(true),
        "mainnet" => Ok(false),
        other => bail!("unknown network {other:?}"),
    }
}

fn address_network(network_flag: bool) -> AddressNetwork {
    if network_flag {
        AddressNetwork::Testnet
    } else {
        AddressNetwork::Mainnet
    }
}

/// The network an address is for, as the ledger reads it. A Byron address
/// says so in its attributes, which Pallas doesn't read for it: a network
/// magic for a test network, and none for mainnet.
fn network_of(address: &Address) -> Result<AddressNetwork> {
    Ok(match address {
        Address::Shelley(s) => s.network(),
        Address::Stake(s) => s.network(),
        Address::Byron(b) => {
            let payload = b.decode().map_err(|e| anyhow!("{e}"))?;
            if payload
                .attributes
                .iter()
                .any(|a| matches!(a, AddrAttrProperty::NetworkTag(_)))
            {
                AddressNetwork::Testnet
            } else {
                AddressNetwork::Mainnet
            }
        }
    })
}

type Enc = Encoder<Vec<u8>>;

/// An asset name in canonical order: its length, then its bytes.
type NameKey<'a> = (usize, &'a [u8]);

/// Writing to a `Vec` can't fail; this keeps the encoders' `?` short.
fn cbor(
    write: impl FnOnce(&mut Enc) -> Result<(), minicbor::encode::Error<std::convert::Infallible>>,
) -> Vec<u8> {
    let mut e = Encoder::new(Vec::new());
    write(&mut e).expect("writing CBOR to memory never fails");
    e.into_writer()
}

// ---------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------

/// ADA and tokens, keyed by (policy, name) in bytes. A token's total is a u128: the ledger holds at most a u64 of a
/// token in one output, but not in several together, so a site's transaction spending a stranger's three mints of
/// 2^63 − 1 of one, which the ledger takes, is read exactly, never refused (chunk 51, w2#5). ADA's stays a u64, which
/// holds 400 times all of it.
#[derive(Default, Clone, Debug, PartialEq, Eq)]
pub struct Amount {
    pub lovelace: u64,
    pub tokens: BTreeMap<(Vec<u8>, Vec<u8>), u128>,
}

impl Amount {
    fn add_token(&mut self, policy: Vec<u8>, name: Vec<u8>, quantity: u128) -> Result<()> {
        let held = self.tokens.entry((policy, name)).or_default();
        *held = held
            .checked_add(quantity)
            .ok_or_else(|| anyhow!("a token amount overflows"))?;
        Ok(())
    }

    fn add(&mut self, other: &Amount) -> Result<()> {
        self.lovelace = self
            .lovelace
            .checked_add(other.lovelace)
            .ok_or_else(|| anyhow!("an ADA amount overflows"))?;
        for ((p, n), q) in &other.tokens {
            self.add_token(p.clone(), n.clone(), *q)?;
        }
        Ok(())
    }

    /// For a figure that's only shown: past a u64 it stays huge, where `add` would refuse the transaction.
    fn add_saturating(&mut self, other: &Amount) {
        self.lovelace = self.lovelace.saturating_add(other.lovelace);
        for (k, q) in &other.tokens {
            let held = self.tokens.entry(k.clone()).or_default();
            *held = held.saturating_add(*q);
        }
    }

    fn of_row(row: &KoiosRow) -> Result<Amount> {
        let mut amount = Amount {
            lovelace: row.value.parse().map_err(|_| {
                anyhow!(
                    "UTxO {}#{} has no readable value",
                    row.tx_hash,
                    row.tx_index
                )
            })?,
            tokens: BTreeMap::new(),
        };
        for a in row.asset_list.iter().flatten() {
            // One output holds a u64 of a token at most.
            let quantity: u64 = a
                .quantity
                .parse()
                .map_err(|_| anyhow!("a token quantity isn't a whole number: {:?}", a.quantity))?;
            amount.add_token(
                hex::decode(&a.policy_id)?,
                hex::decode(&a.asset_name)?,
                u128::from(quantity),
            )?;
        }
        Ok(amount)
    }

    fn of_value(value: &conway::Value) -> Result<Amount> {
        let mut amount = Amount::default();
        match value {
            conway::Value::Coin(c) => amount.lovelace = *c,
            conway::Value::Multiasset(c, assets) => {
                amount.lovelace = *c;
                for (policy, names) in assets.iter() {
                    for (name, q) in names.iter() {
                        amount.add_token(
                            policy.to_vec(),
                            name.to_vec(),
                            u128::from(u64::from(q)),
                        )?;
                    }
                }
            }
        }
        Ok(amount)
    }

    fn of_legacy(value: &pallas_primitives::alonzo::Value) -> Result<Amount> {
        let mut amount = Amount::default();
        match value {
            pallas_primitives::alonzo::Value::Coin(c) => amount.lovelace = *c,
            pallas_primitives::alonzo::Value::Multiasset(c, assets) => {
                amount.lovelace = *c;
                for (policy, names) in assets.iter() {
                    for (name, q) in names.iter() {
                        amount.add_token(policy.to_vec(), name.to_vec(), u128::from(*q))?;
                    }
                }
            }
        }
        Ok(amount)
    }

    pub fn tokens_out(&self) -> Vec<Token> {
        self.tokens
            .iter()
            .map(|((p, n), q)| Token {
                policy_id: hex::encode(p),
                asset_name: hex::encode(n),
                quantity: q.to_string(),
            })
            .collect()
    }

    /// CIP-30's `Value`: the coin alone, or `[coin, multiasset]`, in
    /// canonical order (policies by bytes, names by length, then bytes). A
    /// token's total past a u64, which no `Value` holds, is written as
    /// u64::MAX, CIP-30's own ceiling (chunk 51, w2#5).
    fn encode(&self, e: &mut Enc) -> Result<(), minicbor::encode::Error<std::convert::Infallible>> {
        let nonzero: Vec<_> = self.tokens.iter().filter(|(_, q)| **q > 0).collect();
        if nonzero.is_empty() {
            e.u64(self.lovelace)?;
            return Ok(());
        }
        // Names by (length, bytes): CBOR's canonical order for byte-string keys.
        let mut policies: BTreeMap<&[u8], BTreeMap<NameKey, u64>> = BTreeMap::new();
        for ((p, n), q) in nonzero {
            policies.entry(p.as_slice()).or_default().insert(
                (n.len(), n.as_slice()),
                u64::try_from(*q).unwrap_or(u64::MAX),
            );
        }
        e.array(2)?.u64(self.lovelace)?.map(policies.len() as u64)?;
        for (policy, names) in policies {
            e.bytes(policy)?.map(names.len() as u64)?;
            for ((_, name), q) in names {
                e.bytes(name)?.u64(q)?;
            }
        }
        Ok(())
    }
}

/// The change from `before` to `after`, per asset: ADA and each token that
/// moved, with its sign.
fn difference(before: &Amount, after: &Amount) -> (i128, Vec<Token>) {
    let lovelace = i128::from(after.lovelace) - i128::from(before.lovelace);
    let keys: BTreeSet<_> = before.tokens.keys().chain(after.tokens.keys()).collect();
    // A total is a sum of a transaction's u64s, far under i128::MAX, so the difference is exact.
    let signed = |q: Option<&u128>| i128::try_from(*q.unwrap_or(&0)).unwrap_or(i128::MAX);
    let tokens = keys
        .into_iter()
        .filter_map(|k| {
            let d = signed(after.tokens.get(k)) - signed(before.tokens.get(k));
            (d != 0).then(|| Token {
                policy_id: hex::encode(&k.0),
                asset_name: hex::encode(&k.1),
                quantity: d.to_string(),
            })
        })
        .collect();
    (lovelace, tokens)
}

// ---------------------------------------------------------------------------
// What a dApp is shown (getBalance, getUtxos, the addresses)
// ---------------------------------------------------------------------------

/// A UTxO as CIP-30's `TransactionUnspentOutput`: `[input, output]`, the
/// output as the ledger holds it. The legacy array, unless it holds an inline
/// datum or a reference script, which only the map form carries: the script
/// too, since Conway's fee counts one on a spent input, and a site that
/// prices its fee from what it's handed would come up short (chunk 51, w2#4).
/// One whose script can't be written ([`script_ref`]) is refused, never
/// handed over without it.
pub fn utxo_cbor(row: &KoiosRow) -> Result<Vec<u8>> {
    let tx_hash = hex::decode(&row.tx_hash)?;
    if tx_hash.len() != 32 {
        bail!(
            "UTxO {}#{} has a malformed transaction hash",
            row.tx_hash,
            row.tx_index
        );
    }
    let address = row_address(row)?.to_vec();
    let amount = Amount::of_row(row)?;
    let inline = row
        .inline_datum
        .as_ref()
        .map(|d| hex::decode(&d.bytes))
        .transpose()?;
    let datum_hash = row.datum_hash.as_ref().map(hex::decode).transpose()?;
    let script = script_ref(row)?;
    Ok(cbor(|e| {
        e.array(2)?.array(2)?.bytes(&tx_hash)?.u64(row.tx_index)?;
        match (inline, datum_hash, script) {
            (None, Some(hash), None) => {
                e.array(3)?.bytes(&address)?;
                amount.encode(e)?;
                e.bytes(&hash)?;
            }
            (None, None, None) => {
                e.array(2)?.bytes(&address)?;
                amount.encode(e)?;
            }
            (inline, hash, script) => {
                let datum = inline.is_some() || hash.is_some();
                e.map(2 + u64::from(datum) + u64::from(script.is_some()))?
                    .u8(0)?
                    .bytes(&address)?
                    .u8(1)?;
                amount.encode(e)?;
                match (inline, hash) {
                    // [1, #6.24(bytes .cbor plutus_data)]
                    (Some(datum), _) => {
                        e.u8(2)?
                            .array(2)?
                            .u8(1)?
                            .tag(minicbor::data::Tag::new(24))?
                            .bytes(&datum)?;
                    }
                    // [0, datum hash]
                    (None, Some(hash)) => {
                        e.u8(2)?.array(2)?.u8(0)?.bytes(&hash)?;
                    }
                    (None, None) => {}
                }
                // #6.24(bytes .cbor script)
                if let Some(script) = script {
                    e.u8(3)?.tag(minicbor::data::Tag::new(24))?.bytes(&script)?;
                }
            }
        }
        Ok(())
    }))
}

/// A row's reference script as an output holds it, `[kind, script]`, which
/// the output wraps in `#6.24(bytes)`: kind 0 with a native script's CBOR as
/// it is, or 1 to 3 with a Plutus V1 to V3 script's bytes as a byte string.
/// None for a row without one. One that can't be written as the ledger holds
/// it is refused: no bytes (Koios and the data layer give none for a native
/// script), bytes that aren't hex or that disagree with the size or the hash
/// given, a type the ledger has no script of, or a native script that isn't
/// one CBOR item within `MAX_DEPTH` levels, which a site's decoder reads by
/// recursion, as Pallas does (chunk 51, w2#4).
fn script_ref(row: &KoiosRow) -> Result<Option<Vec<u8>>> {
    let Some(script) = &row.reference_script else {
        return Ok(None);
    };
    let cant = || {
        anyhow!(
            "UTxO {}#{} holds a reference script the wallet can't hand over whole",
            row.tx_hash,
            row.tx_index
        )
    };
    let kind: u8 = match script.kind.as_deref() {
        Some("timelock" | "multisig") => 0,
        Some("plutusV1") => 1,
        Some("plutusV2") => 2,
        Some("plutusV3") => 3,
        _ => return Err(cant()),
    };
    let bytes = script
        .bytes
        .as_deref()
        .and_then(|b| hex::decode(b).ok())
        .filter(|b| !b.is_empty())
        .ok_or_else(cant)?;
    let sized = script.size.is_none_or(|size| size == bytes.len() as u64);
    let hashed = script.hash.as_deref().is_none_or(|hash| {
        hash.eq_ignore_ascii_case(&hex::encode(Hasher::<224>::hash_tagged(&bytes, kind)))
    });
    let whole = kind != 0 || within_depth(&bytes, MAX_DEPTH);
    if !(sized && hashed && whole) {
        return Err(cant());
    }
    Ok(Some(cbor(|e| {
        e.array(2)?.u8(kind)?;
        if kind == 0 {
            e.writer_mut().extend_from_slice(&bytes);
        } else {
            e.bytes(&bytes)?;
        }
        Ok(())
    })))
}

/// The account's UTxOs as CIP-30's `TransactionUnspentOutput`s
/// ([`utxo_cbor`]), leaving out each whose reference script can't be written
/// ([`script_ref`]): a site would price spending it short (chunk 51, w2#4).
/// The worker leaves out the same ones first (dapp.ts `available`), so
/// getBalance counts what getUtxos hands over.
pub fn utxos_cbor(rows: &[KoiosRow]) -> Result<Vec<Vec<u8>>> {
    rows.iter()
        .filter(|row| script_ref(row).is_ok())
        .map(utxo_cbor)
        .collect()
}

/// A UTxO a browser wallet hands a site (CIP-30's `getUtxos`): its
/// `TransactionUnspentOutput`, `[input, output]` in hex, as the row the
/// account builders take. The reverse of [`utxo_cbor`], read as the ledger
/// reads an output: the legacy array or the map, either length.
///
/// `None` for a UTxO the payer's key can't spend alone, at a script's
/// payment credential or a Byron address: the pay page leaves it out (chunk
/// 60). An error for bytes that aren't one such item, or for an address on
/// another network ([`OtherNetwork`]). Only what the builders read is filled
/// in: the block, the epoch, a token's decimals and fingerprint aren't in the
/// bytes, and nothing that builds a payment reads them.
pub fn utxo_row(cbor_hex: &str, network_flag: bool) -> Result<Option<UtxoResponse>> {
    let bytes =
        hex::decode(cbor_hex.trim()).map_err(|_| anyhow!("a UTxO from the wallet isn't hex"))?;
    check_nesting(&bytes)?;
    let unreadable = |e: minicbor::decode::Error| anyhow!("a UTxO from the wallet isn't one: {e}");
    let mut d = Decoder::new(&bytes);

    let pair = d.array().map_err(unreadable)?;
    let input = d.array().map_err(unreadable)?;
    let tx_hash = d.bytes().map_err(unreadable)?;
    if tx_hash.len() != 32 {
        bail!("a UTxO from the wallet has a malformed transaction hash");
    }
    let tx_hash = hex::encode(tx_hash);
    let tx_index = d.u64().map_err(unreadable)?;
    if !at_end(&mut d, input, 2)? {
        bail!("a UTxO from the wallet has a malformed input");
    }

    let mut address = None;
    let mut amount = None;
    let mut datum_hash = None;
    let mut inline_datum = None;
    let mut reference_script = None;
    match d.datatype().map_err(unreadable)? {
        // [address, amount, ? datum_hash]
        Type::Array | Type::ArrayIndef => {
            let n = d.array().map_err(unreadable)?;
            address = Some(d.bytes().map_err(unreadable)?);
            amount = Some(raw_item(&mut d)?);
            if !at_end(&mut d, n, 2)? {
                datum_hash = Some(hex::encode(d.bytes().map_err(unreadable)?));
                if !at_end(&mut d, n, 3)? {
                    bail!("a UTxO from the wallet has a malformed output");
                }
            }
        }
        // {0: address, 1: amount, ? 2: datum_option, ? 3: script_ref}
        Type::Map | Type::MapIndef => {
            let n = d.map().map_err(unreadable)?;
            let mut read = 0;
            let mut seen = BTreeSet::new();
            while !at_end(&mut d, n, read)? {
                let key = d.u8().map_err(unreadable)?;
                if !seen.insert(key) {
                    bail!("a UTxO from the wallet names a field of its output twice");
                }
                match key {
                    0 => address = Some(d.bytes().map_err(unreadable)?),
                    1 => amount = Some(raw_item(&mut d)?),
                    2 => {
                        let option = d.array().map_err(unreadable)?;
                        match d.u8().map_err(unreadable)? {
                            0 => datum_hash = Some(hex::encode(d.bytes().map_err(unreadable)?)),
                            1 => {
                                embedded(&mut d)?;
                                let datum = d.bytes().map_err(unreadable)?;
                                inline_datum = Some(seedelf_koios::koios::InlineDatum {
                                    bytes: hex::encode(datum),
                                    value: serde_json::Value::Null,
                                });
                            }
                            _ => bail!("a UTxO from the wallet has a datum of no known kind"),
                        }
                        if !at_end(&mut d, option, 2)? {
                            bail!("a UTxO from the wallet has a malformed datum");
                        }
                    }
                    3 => {
                        embedded(&mut d)?;
                        reference_script = Some(script_of_bytes(d.bytes().map_err(unreadable)?)?);
                    }
                    _ => bail!("a UTxO from the wallet has an output field of no known kind"),
                }
                read += 1;
            }
        }
        _ => bail!("a UTxO from the wallet has no output"),
    }
    if !at_end(&mut d, pair, 2)? || d.position() != bytes.len() {
        bail!("a UTxO from the wallet has bytes after its end");
    }
    let (Some(address), Some(amount)) = (address, amount) else {
        bail!("a UTxO from the wallet has no address or no amount");
    };

    let address = Address::from_bytes(address)
        .map_err(|e| anyhow!("a UTxO from the wallet has an unreadable address: {e}"))?;
    let Address::Shelley(shelley) = &address else {
        return Ok(None);
    };
    let network = if network_flag {
        AddressNetwork::Testnet
    } else {
        AddressNetwork::Mainnet
    };
    if shelley.network() != network {
        return Err(OtherNetwork.into());
    }
    let ShelleyPaymentPart::Key(key) = shelley.payment() else {
        return Ok(None);
    };

    let (lovelace, tokens) = read_value(&hex::encode(amount))?;
    Ok(Some(UtxoResponse {
        tx_hash,
        tx_index,
        address: address.to_bech32().map_err(|e| anyhow!("{e}"))?,
        value: lovelace.to_string(),
        stake_address: None,
        payment_cred: hex::encode(key),
        epoch_no: 0,
        block_height: 0,
        block_time: 0,
        datum_hash,
        inline_datum,
        reference_script,
        asset_list: Some(
            tokens
                .into_iter()
                .map(|t| seedelf_koios::koios::Asset {
                    decimals: 0,
                    quantity: t.quantity,
                    policy_id: t.policy_id,
                    asset_name: t.asset_name,
                    fingerprint: String::new(),
                })
                .collect(),
        ),
        is_spent: false,
    }))
}

/// [`utxo_row`]'s refusal of a UTxO at an address on another network than the
/// one asked for. It says the wallet itself is on the wrong network, so a
/// caller reads nothing of its; any other UTxO `utxo_row` can't read is that
/// UTxO's alone, which anyone can send to any address.
#[derive(Debug)]
pub struct OtherNetwork;

impl std::fmt::Display for OtherNetwork {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("the wallet's UTxOs are on another network")
    }
}

impl std::error::Error for OtherNetwork {}

/// The tag an output's inline datum and reference script are wrapped in,
/// `#6.24`: CBOR embedded in a byte string.
fn embedded(d: &mut Decoder) -> Result<()> {
    let tag = d
        .tag()
        .map_err(|e| anyhow!("a UTxO from the wallet isn't one: {e}"))?;
    if tag != minicbor::data::Tag::new(24) {
        bail!("a UTxO from the wallet wraps its datum or script in the wrong tag");
    }
    Ok(())
}

/// A reference script as an output holds it, `[kind, script]` ([`script_ref`]),
/// as the row a builder prices: a native script's CBOR, or a Plutus script's
/// own bytes, with its size and hash.
fn script_of_bytes(held: &[u8]) -> Result<seedelf_koios::koios::ReferenceScript> {
    let cant = |e: minicbor::decode::Error| {
        anyhow!("a UTxO from the wallet holds an unreadable reference script: {e}")
    };
    let mut d = Decoder::new(held);
    let n = d.array().map_err(cant)?;
    let kind = d.u8().map_err(cant)?;
    let bytes = match kind {
        0 => raw_item(&mut d)?.to_vec(),
        1..=3 => d.bytes().map_err(cant)?.to_vec(),
        _ => bail!("a UTxO from the wallet holds a reference script of no known kind"),
    };
    if !at_end(&mut d, n, 2)? || d.position() != held.len() || bytes.is_empty() {
        bail!("a UTxO from the wallet holds a malformed reference script");
    }
    Ok(seedelf_koios::koios::ReferenceScript {
        hash: Some(hex::encode(Hasher::<224>::hash_tagged(&bytes, kind))),
        size: Some(bytes.len() as u64),
        kind: Some(
            match kind {
                0 => "timelock",
                1 => "plutusV1",
                2 => "plutusV2",
                _ => "plutusV3",
            }
            .to_string(),
        ),
        bytes: Some(hex::encode(bytes)),
    })
}

/// A balance as CIP-30's `Value`. The worker sums each token exactly, and a
/// stranger's three mints of one to the account pass a u64 together: such a
/// total is written as u64::MAX, CIP-30's own ceiling ([`Amount::encode`]),
/// so one stranger's token can't fail the whole call for every site (chunk
/// 51, w2#5). One that isn't a whole number is still refused.
pub fn value_cbor(lovelace: &str, tokens: &[Token]) -> Result<Vec<u8>> {
    let mut amount = Amount {
        lovelace: lovelace
            .parse()
            .map_err(|_| anyhow!("the balance isn't a whole number of lovelace"))?,
        tokens: BTreeMap::new(),
    };
    for t in tokens {
        let quantity = match t.quantity.parse::<u128>() {
            Ok(quantity) => quantity,
            // A whole number past even a u128 is as far past what a Value holds.
            Err(e) if *e.kind() == std::num::IntErrorKind::PosOverflow => u128::MAX,
            Err(_) => bail!("a token quantity isn't a whole number: {:?}", t.quantity),
        };
        let held = amount
            .tokens
            .entry((hex::decode(&t.policy_id)?, hex::decode(&t.asset_name)?))
            .or_default();
        *held = held.saturating_add(quantity);
    }
    Ok(cbor(|e| amount.encode(e)))
}

/// An address as CIP-30 hands it over: its bytes, in hex.
pub fn address_hex(bech32: &str) -> Result<String> {
    Ok(Address::from_bech32(bech32)
        .map_err(|e| anyhow!("unreadable address {bech32:?}: {e}"))?
        .to_hex())
}

/// The most policies and tokens, all together, an amount a dApp asks for may
/// name: far past any balance a site covers with one call, and each is a few
/// hundred bytes here, so a site's amount can't run the module out of memory
/// (independent review M15).
pub const MAX_VALUE_ENTRIES: usize = 1_000;

/// An amount a dApp asks for (`getUtxos(amount)`, `getCollateral`): a CIP-30
/// `Value` in hex. Lenient about encodings: definite or indefinite lengths,
/// and a zero quantity counts as none. One naming more than
/// `MAX_VALUE_ENTRIES` policies and tokens is refused as it's read.
pub fn read_value(value_hex: &str) -> Result<(u64, Vec<Token>)> {
    let bytes = hex::decode(value_hex.trim()).map_err(|_| anyhow!("the amount isn't hex"))?;
    let mut d = minicbor::Decoder::new(&bytes);
    let unreadable = |e: minicbor::decode::Error| anyhow!("the amount isn't a Cardano value: {e}");
    use minicbor::data::Type;
    let mut tokens = Vec::new();
    let mut entries = 0usize;
    let mut count = || -> Result<()> {
        entries += 1;
        if entries > MAX_VALUE_ENTRIES {
            bail!("the amount names more than {MAX_VALUE_ENTRIES} tokens");
        }
        Ok(())
    };
    let lovelace = match d.datatype().map_err(unreadable)? {
        Type::Array | Type::ArrayIndef => {
            d.array().map_err(unreadable)?;
            let lovelace = d.u64().map_err(unreadable)?;
            let policies = d.map().map_err(unreadable)?;
            let mut i = 0;
            while policies.is_none_or(|n| i < n) {
                if policies.is_none() && d.datatype().map_err(unreadable)? == Type::Break {
                    d.skip().ok();
                    break;
                }
                count()?;
                let policy = d.bytes().map_err(unreadable)?.to_vec();
                let names = d.map().map_err(unreadable)?;
                let mut j = 0;
                while names.is_none_or(|n| j < n) {
                    if names.is_none() && d.datatype().map_err(unreadable)? == Type::Break {
                        d.skip().ok();
                        break;
                    }
                    count()?;
                    let name = d.bytes().map_err(unreadable)?.to_vec();
                    let quantity = d.u64().map_err(unreadable)?;
                    if quantity > 0 {
                        tokens.push(Token {
                            policy_id: hex::encode(&policy),
                            asset_name: hex::encode(&name),
                            quantity: quantity.to_string(),
                        });
                    }
                    j += 1;
                }
                i += 1;
            }
            lovelace
        }
        _ => d.u64().map_err(unreadable)?,
    };
    Ok((lovelace, tokens))
}

// ---------------------------------------------------------------------------
// The account's keys
// ---------------------------------------------------------------------------

/// The account's key hashes: every payment key in range, the stake key
/// (`2/0` for the public account, `2/i` for private session `i`), and the
/// DRep key (`3/0`) when the site was given governance (CIP-95, chunk 21).
/// Without that grant the DRep key is a stranger's, as any key is: a site
/// that wasn't given it learns nothing of whose it is.
struct Keys {
    payment: HashMap<Hash<28>, KeyPath>,
    stake: Hash<28>,
    drep: Option<Hash<28>>,
}

fn keys_of(
    account: &CardanoAccount,
    paths: &[KeyPath],
    stake_index: u32,
    governance: bool,
) -> Result<Keys> {
    let mut payment = HashMap::new();
    for p in paths {
        let role = match p.role {
            0 => Role::Receive,
            1 => Role::Change,
            r => bail!("a payment key is on the receive (0) or change (1) chain, not {r}"),
        };
        payment.insert(account.key_hash(role, p.index)?, *p);
    }
    Ok(Keys {
        payment,
        stake: account.key_hash(Role::Staking, stake_index)?,
        drep: if governance {
            Some(account.key_hash(Role::Drep, 0)?)
        } else {
            None
        },
    })
}

/// Who a key-signed thing needs: one of the account's keys, or someone else.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
enum Signer {
    Payment(KeyPath),
    Stake,
    /// The DRep key `3/0`, only with governance granted.
    Drep,
}

impl Keys {
    fn of_hash(&self, hash: &Hash<28>) -> Option<Signer> {
        if *hash == self.stake {
            return Some(Signer::Stake);
        }
        if self.drep == Some(*hash) {
            return Some(Signer::Drep);
        }
        self.payment.get(hash).copied().map(Signer::Payment)
    }

    /// The key path of an address that's the account's: one of its payment
    /// keys, with its stake key as the staking part, as every address the
    /// wallet hands out has. Its payment key under anyone else's staking
    /// part, none or a pointer is someone else's address: the account could
    /// spend what's there, but its stake would earn and vote for them.
    fn own_address(&self, address: &Address) -> Option<KeyPath> {
        let Address::Shelley(s) = address else {
            return None;
        };
        match (s.payment(), s.delegation()) {
            (ShelleyPaymentPart::Key(h), ShelleyDelegationPart::Key(stake))
                if *stake == self.stake =>
            {
                self.payment.get(h).copied()
            }
            _ => None,
        }
    }

    /// Whether an address has one of the account's payment keys, whatever
    /// its staking part.
    fn has_payment_key(&self, address: &Address) -> bool {
        matches!(address, Address::Shelley(s)
            if matches!(s.payment(), ShelleyPaymentPart::Key(h) if self.payment.contains_key(h)))
    }
}

// ---------------------------------------------------------------------------
// A site's CBOR, before anything decodes it
// ---------------------------------------------------------------------------

/// The largest transaction a site may ask the wallet to read: four times the
/// ledger's limit today (16 KiB), so a raise of it breaks no site. Reading
/// checks every register datum's points, about a millisecond each, so this
/// keeps a read well under a second.
pub(crate) const MAX_TX_BYTES: usize = 64 * 1024;

// How deep a site's CBOR may nest is core's to say (`seedelf_core::cbor`:
// `check_nesting`, `MAX_DEPTH`, 128 levels). It's the one walk in
// WebAssembly, run before the connector's read and Transaction details
// decode, and on a DEX's swap (`orders::check_cancels`); `ogmiosUtxos`
// decodes without it, behind the worker's `nestsWithin`.

/// Refuses bytes that aren't one transaction and nothing after it, within
/// core's nesting limit ([`check_nesting`]): before the connector reads a
/// site's transaction to sign it ([`inspect_tx`], [`sign_tx`]), Transaction
/// details decodes one (`decode::decode_tx`), or the wallet adds its
/// witnesses to one ([`attach_witnesses`]). `<tx>00` is two items, not
/// CIP-30's `cbor<transaction>`, and the node reads no bytes after a
/// transaction's end. Pallas's decoders stop at the first item's end, so
/// without this the connector read and signed a transaction every other
/// reader refused, and the sign window's checks on Transaction details'
/// decode went silent (chunk 51, sign#1).
pub(crate) fn one_transaction(bytes: &[u8]) -> Result<()> {
    check_nesting(bytes)?;
    let mut whole = minicbor::Decoder::new(bytes);
    match whole.skip() {
        Ok(()) if whole.position() == bytes.len() => Ok(()),
        Ok(()) => bail!("The wallet can't read this transaction: it has bytes after its end."),
        Err(e) => bail!("The wallet can't read this transaction: {e}"),
    }
}

// ---------------------------------------------------------------------------
// What a dApp's transaction does
// ---------------------------------------------------------------------------

/// A dApp's transaction to read (and later sign), as JSON from the extension.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TxRequest {
    pub network: String,
    pub tx_cbor: String,
    /// The account's payment keys in range, as discovery found them.
    pub keys: Vec<KeyPath>,
    /// The UTxOs its inputs and collateral spend, as far as the extension
    /// could find them: the account's own (fresh, or from a transaction it
    /// signed that isn't on chain yet), and others' from Koios.
    pub inputs: Vec<KoiosRow>,
    #[serde(default)]
    pub partial_sign: bool,
    /// The stake key's index: 0 for the public account, `i` for private
    /// session `i`, whose stake key is `2/i`.
    #[serde(default)]
    pub stake_index: u32,
    /// The deposit the stake key paid when it registered (Koios's
    /// `account_info.deposit`), in lovelace, as a number or a string: what an
    /// old deregistration certificate gets back, which it doesn't say.
    /// Without it, the account's own is refused.
    #[serde(default, deserialize_with = "lovelace_or_none")]
    pub stake_deposit: Option<u64>,
    /// The site was given governance (CIP-95): the account's DRep key `3/0`
    /// signs its DRep certificates and votes. Never for a private session.
    #[serde(default)]
    pub governance: bool,
}

/// An amount of lovelace a request may give as a JSON number or a decimal
/// string (as Koios writes them), or leave out.
fn lovelace_or_none<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<u64>, D::Error> {
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Lovelace {
        Number(u64),
        Text(String),
    }
    match Option::<Lovelace>::deserialize(d)? {
        None => Ok(None),
        Some(Lovelace::Number(n)) => Ok(Some(n)),
        Some(Lovelace::Text(text)) => text
            .parse()
            .map(Some)
            .map_err(|_| serde::de::Error::custom(format!("{text:?} isn't an amount of lovelace"))),
    }
}

/// One output paying anyone but the account.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Paid {
    /// Which of the body's outputs it is.
    pub tx_index: u64,
    pub address: String,
    pub lovelace: String,
    pub tokens: Vec<Token>,
    /// "hash", "inline" or none.
    pub datum: Option<String>,
    /// The address is a script's: a contract holds what it's paid.
    pub script: bool,
    /// Into Seedelf Wallet's contract ([`spender`]), by its inline datum:
    /// "register" when it's a register only its key's holder can spend,
    /// "none" when there's no datum or register, or anyone can prove it
    /// (anyone could take it), and "dead" when no proof can meet it (no one
    /// ever can). "hash" for a datum kept by hash, whatever the witness set
    /// carries (chunk 51, r2sign#1): no Seedelf Wallet ever finds or spends
    /// such a payment, and who can take it is the preimage's to decide.
    /// "script-ref" for a register only its key's holder can spend on an
    /// output that carries a reference script too (chunk 51, l3sign#1): its
    /// owner's, but no Seedelf Wallet spend takes it yet and the private
    /// balance leaves it out, so it's never read as a Seedelf payment.
    pub seedelf: Option<String>,
    /// The register it's paid under, where `seedelf` is "register" or
    /// "script-ref": one only its key's holder can spend. Read here, from the
    /// bytes signed, so the worker matches it against the kept contract view
    /// and notes a payment into the user's own Seedelf from what the
    /// signature covers, never from a second decode a site can make fail
    /// (chunk 51, sign#1).
    pub register: Option<PaidRegister>,
    /// The address has one of the account's payment keys, but someone
    /// else's staking part, or none: the account could spend what's there,
    /// but its stake would earn and vote for whoever holds that part. So
    /// it's paid, not the account's.
    pub own_payment_key: bool,
}

/// A register's two points as its datum writes them (hex), each joined
/// whole: its generator and its public value.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PaidRegister {
    pub generator: String,
    pub public_value: String,
}

/// One of the account's outputs, kept by the extension until it's on chain,
/// so a dApp's next transaction can spend it.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct OwnOutput {
    pub tx_index: u64,
    pub address: String,
    pub role: u32,
    pub index: u32,
    pub lovelace: String,
    pub tokens: Vec<Token>,
    pub inline_datum: Option<String>,
    pub datum_hash: Option<String>,
    /// The Plutus reference script to hand to a site with the output while
    /// it waits for confirmation ([`script_of`]).
    pub reference_script: Option<KoiosScript>,
}

/// Only count money as returned if the wallet can price spending it after
/// confirmation. Koios and the data layer give the bytes of Plutus scripts
/// but omit native scripts' bytes. Core needs the bytes of a spent input's
/// script for the fee (`utxos::reference_script_size`).
fn script_of(out: &conway::TransactionOutput) -> Result<Option<KoiosScript>> {
    let conway::PseudoTransactionOutput::PostAlonzo(o) = out else {
        return Ok(None);
    };
    let Some(script) = &o.script_ref else {
        return Ok(None);
    };
    let unspendable = || {
        anyhow!(
            "The wallet won't sign this transaction. A reference script would prevent the wallet from spending funds returned to you after confirmation."
        )
    };
    let (kind, tag, bytes) = match &script.0 {
        conway::PseudoScript::NativeScript(_) => return Err(unspendable()),
        conway::PseudoScript::PlutusV1Script(s) => ("plutusV1", 1, s.as_ref()),
        conway::PseudoScript::PlutusV2Script(s) => ("plutusV2", 2, s.as_ref()),
        conway::PseudoScript::PlutusV3Script(s) => ("plutusV3", 3, s.as_ref()),
    };
    if bytes.is_empty() {
        return Err(unspendable());
    }
    Ok(Some(KoiosScript {
        hash: Some(hex::encode(Hasher::<224>::hash_tagged(bytes, tag))),
        size: Some(bytes.len() as u64),
        kind: Some(kind.to_string()),
        bytes: Some(hex::encode(bytes)),
    }))
}

/// A certificate, in words the extension turns into a sentence.
#[derive(Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct Cert {
    /// "register", "unregister", "delegate", "vote", "register-delegate",
    /// "register-vote", "delegate-vote", "register-delegate-vote", "drep",
    /// "pool" or "committee".
    pub kind: String,
    /// A DRep certificate's profile address, as text: control and bidi
    /// characters out, so a site can't reorder what's around it (C14).
    pub anchor: Option<String>,
    /// It's about the account's own stake key; a deregistration, whose
    /// deposit comes back, about any of its keys, whose witness the ledger
    /// takes all the same (a bounty report against 1.11.0).
    pub own: bool,
    /// The stake key it's about, as its hash (hex), the account's own or
    /// anyone's: a registration's, a stop's or a delegation's, alone or
    /// together, and a pool registration's reward account's (1.5.0's last
    /// review, L1). None for a script's, and for a pool's retirement, a
    /// DRep's or the committee's. The extension names it when it's another
    /// of the wallet's: an old-style registration of one, or a pool's reward
    /// account, needs no signature of that key's, and signing ties the two
    /// (1.5.0's release review, X05).
    pub credential: Option<String>,
    /// The pool it stakes with, or a stake pool's own certificate's pool.
    pub pool: Option<String>,
    /// A stake pool's own certificate (kind "pool"): "register" (a new pool,
    /// or new terms for one) or "retire".
    pub pool_action: Option<String>,
    pub drep: Option<String>,
    pub deposit: Option<String>,
    pub refund: Option<String>,
    /// A DRep's own certificate (kind "drep"): "register", "update" or
    /// "retire". `own` when the DRep is the account's: its DRep key with
    /// governance granted, or for a retirement any of its keys.
    pub drep_action: Option<String>,
}

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Withdrawal {
    pub address: String,
    pub lovelace: String,
    /// From a reward account under one of the account's keys: its stake key, or
    /// another of its keys, whose witness withdraws it all the same.
    pub own: bool,
}

/// A governance proposal, and whose stake key its deposit goes back to when
/// the action ends: the reward account it names, which can be anyone's (a
/// bounty report against 1.7.1). It takes no signature of that key's.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Proposal {
    /// Its kind, as the transaction view names it (decode.rs `action_kind`).
    pub action: String,
    pub deposit: String,
    /// The reward account it goes back to, bech32, as a withdrawal's.
    pub address: String,
    /// It's the account's own stake key's. A script's never is.
    pub own: bool,
    /// That stake key, its hash in hex, the account's own or anyone's: the
    /// extension names it when it's another of the wallet's, as it does a
    /// certificate's (X05). None for a script's.
    pub credential: Option<String>,
    /// The stake keys a treasury withdrawal pays, their hashes in hex, the
    /// account's own or anyone's: each takes no signature of its key's, as
    /// the deposit's return doesn't, and the extension ties one that's
    /// another of the wallet's (1.7.2's release review, pr357#0). A script's
    /// is left out, as is one that isn't a reward address, which the ledger
    /// can't decode either. Empty for any other kind.
    pub recipients: Vec<String>,
}

#[derive(Serialize, Debug, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct CollateralOut {
    /// How many of the account's UTxOs are put up.
    pub own: usize,
    /// What they hold, in ADA.
    pub lovelace: String,
    /// The most the network takes if a script refuses (`total_collateral`), when given.
    pub total: Option<String>,
    /// Returned to the account from the collateral if it's taken.
    pub returned_lovelace: Option<String>,
    /// What the account loses if a contract refuses it: the collateral
    /// put up, less what comes back.
    pub at_risk: String,
}

/// A vote the account's own DRep casts, for the signing prompt (C14).
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Ballot {
    pub tx_hash: String,
    pub index: u32,
    /// "yes", "no" or "abstain".
    pub vote: String,
}

/// What a dApp's transaction does to the public account, for the signing prompt.
#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TxSummary {
    pub tx_hash: String,
    pub fee: String,
    /// The account's change: ADA (signed lovelace) and each token that moved.
    /// Its ADA is what comes back less what the account puts in: its UTxOs
    /// and its staking both.
    pub net_lovelace: String,
    pub net_tokens: Vec<Token>,
    /// What the account's UTxOs put in, and what comes back to it.
    pub spent_lovelace: String,
    pub returned_lovelace: String,
    /// What the account puts in from its staking: the rewards it withdraws
    /// and the deposit its stake key gets back. It's the account's money as
    /// much as its UTxOs are, so it counts in the net. Any of it the
    /// account's outputs don't hold (`returned_lovelace` beyond
    /// `spent_lovelace`) goes to the others it pays, or to the fee.
    pub staking_lovelace: String,
    /// How many of the account's UTxOs it spends.
    pub own_inputs: usize,
    /// Outputs to anyone else.
    pub paid: Vec<Paid>,
    pub own_outputs: Vec<OwnOutput>,
    /// Tokens minted (positive) or burned.
    pub mint: Vec<Token>,
    pub certificates: Vec<Cert>,
    pub withdrawals: Vec<Withdrawal>,
    pub collateral: Option<CollateralOut>,
    /// It runs smart contracts (it has redeemers), so its collateral is at stake.
    pub scripts: bool,
    pub reference_inputs: usize,
    pub votes: usize,
    /// Of `votes`, the ones cast by the account's own DRep (governance granted).
    pub own_votes: usize,
    /// Each of them: which governance action, and how (C14).
    pub own_ballots: Vec<Ballot>,
    pub proposals: Vec<Proposal>,
    pub donation: Option<String>,
    /// CIP-20's message (label 674), when there is one.
    pub note: Option<Vec<String>>,
    /// Any metadata at all.
    pub metadata: bool,
    /// The metadata it carries isn't what the body's hash commits to, and the
    /// body is what's signed: a site can send other metadata with the
    /// signature, or none. A hash with no metadata, or metadata with no hash,
    /// too, and metadata whose bytes couldn't be read for the hash. Read here,
    /// from the bytes signed (chunk 51, G5's notes; sign#1). Left out of the
    /// JSON when false, as the worker's `metadataMismatch?: true` reads it.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub metadata_mismatch: bool,
    pub valid_from: Option<u64>,
    pub valid_until: Option<u64>,
    /// The account's keys that sign: "0/3", "1/0", "stake".
    pub signs: Vec<String>,
    /// Inputs and collateral the wallet couldn't find anywhere
    /// (`txhash#index`). Only ever with the stake key signing alone: with
    /// any, a payment key's signature is refused.
    pub unknown_inputs: Vec<String>,
    /// The scripts whose reward accounts it pays into, each by its hash (hex),
    /// once: a stake pool registration's reward account (its deposit back at
    /// retirement, and the pool's rewards), a proposal's deposit's return, and
    /// a treasury withdrawal's payee. None of them takes a signature of the
    /// account's. A key's are `Cert::credential`, `Proposal::credential` and
    /// `recipients`. The extension refuses one that's a Lovejoin pool's
    /// `mix_logic`, where money is anyone's to take (chunk 43).
    pub paid_scripts: Vec<String>,
    /// The contract UTxOs it spends, as far as they were found, and what they hold, whoever's they are. Not in the
    /// totals above, which are the account's: an order or a listing is the contract's until it's released.
    pub contract_inputs: usize,
    pub contract_lovelace: String,
    pub contract_tokens: Vec<Token>,
    /// Of what they hold, what doesn't reach the account (`released_from_contracts`).
    pub released_lovelace: String,
    pub released_tokens: Vec<Token>,
    /// One of the account's keys is what a contract here can be asking for: a required signer, named by a contract
    /// UTxO's datum, a contract UTxO whose datum, kept by hash, the transaction leaves out, or a contract input that can
    /// only be a native script's.
    pub key_releases: bool,
    /// A contract UTxO's datum names one of the account's keys, in whatever role: it may be the user's own (an order, a
    /// listing, a position), or not.
    pub names_key: bool,
    /// Signatures it needs from keys that aren't the account's.
    pub others_sign: usize,
    /// The account's signatures are all it needs, as far as the wallet can tell.
    pub complete: bool,
}

struct Inspection {
    summary: TxSummary,
    signers: BTreeSet<Signer>,
    tx_hash: Hash<32>,
}

fn signer_name(s: &Signer) -> String {
    match s {
        Signer::Payment(p) => format!("{}/{}", p.role, p.index),
        Signer::Stake => "stake".to_string(),
        Signer::Drep => "drep".to_string(),
    }
}

/// An output's address bytes, value, inline datum and datum hash (hex).
type OutputParts = (Vec<u8>, Amount, Option<String>, Option<String>);

/// The address and value of an output, however it's written.
fn output_parts(out: &conway::TransactionOutput) -> Result<OutputParts> {
    Ok(match out {
        conway::PseudoTransactionOutput::Legacy(o) => (
            o.address.to_vec(),
            Amount::of_legacy(&o.amount)?,
            None,
            o.datum_hash.map(|h| hex::encode(h.as_ref())),
        ),
        conway::PseudoTransactionOutput::PostAlonzo(o) => {
            let (inline, hash) = match &o.datum_option {
                Some(conway::PseudoDatumOption::Data(d)) => {
                    let bytes = d.0.encode_fragment().map_err(|e| anyhow!("{e}"))?;
                    (Some(hex::encode(bytes)), None)
                }
                Some(conway::PseudoDatumOption::Hash(h)) => (None, Some(hex::encode(h.as_ref()))),
                None => (None, None),
            };
            (
                o.address.to_vec(),
                Amount::of_value(&o.value)?,
                inline,
                hash,
            )
        }
    })
}

/// Who can spend what's paid into Seedelf Wallet's contract, as the deployed
/// contract decides it (wallet.ak at 5b82530): under a datum it reads as a
/// register the script asks for a proof of that register's key, and under
/// anything else, or no datum, it lets anyone spend.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Spender {
    /// Whoever holds the register's key (`build::is_payable`): a Seedelf payment.
    Owner,
    /// Anyone: there's no register, or its public value is the identity,
    /// `g^0`, whose proof anyone can make.
    Anyone,
    /// No one, ever: a point the contract can't decompress (not 48 bytes, off
    /// the curve or outside the prime-order subgroup) fails the script, and an
    /// identity generator leaves a proof no one can make.
    Nobody,
}

/// The two fields of a datum the contract reads as a register (chunk 51,
/// d1#3): constructor 0, in either spelling the ledger reads alike (tag 121,
/// or the general form `102([0, fields])`), with exactly two fields, both
/// byte strings of any length. It reads the data, not the bytes: how the CBOR
/// writes the list or the strings makes no difference, as it makes none to
/// the contract.
pub(crate) fn register_fields(data: &PlutusData) -> Option<(&[u8], &[u8])> {
    let PlutusData::Constr(c) = data else {
        return None;
    };
    if !matches!((c.tag, c.any_constructor), (121, _) | (102, Some(0))) {
        return None;
    }
    match c.fields.as_slice() {
        [PlutusData::BoundedBytes(g), PlutusData::BoundedBytes(u)] => {
            Some((g.as_slice(), u.as_slice()))
        }
        _ => None,
    }
}

/// Who can spend a payment into the contract under `datum`, its inline datum:
/// none is no datum at all, which the contract lets anyone spend. A datum kept
/// by hash is never read here, carried or not: its output may go on chain
/// without it, and no Seedelf Wallet reads one, so the callers say so instead
/// (chunk 51, r2sign#1).
pub(crate) fn spender(datum: Option<&PlutusData>) -> Spender {
    let Some((g, u)) = datum.and_then(register_fields) else {
        return Spender::Anyone;
    };
    let register = Register::new(hex::encode(g), hex::encode(u));
    if build::is_payable(&register) {
        Spender::Owner
    } else if is_identity(u) && register.is_valid().unwrap_or(false) {
        // g^z = g^r · u^c holds for every c once u is the identity.
        Spender::Anyone
    } else {
        Spender::Nobody
    }
}

/// Whether a compressed G1 point is the identity: `c0`, then 47 zero bytes.
fn is_identity(point: &[u8]) -> bool {
    point.len() == 48 && point[0] == 0xc0 && point[1..].iter().all(|b| *b == 0)
}

/// Whether an output carries a reference script (key 3): a Seedelf UTxO with one is its register's owner's, but the
/// wallet's evaluator can't spend it yet (core's `eval::refusal`), so the private balance leaves it out (chunk 51,
/// l3sign#1). Only the CLI's `sweep --all` brings it back.
fn carries_script(out: &conway::TransactionOutput) -> bool {
    matches!(out, conway::PseudoTransactionOutput::PostAlonzo(o) if o.script_ref.is_some())
}

/// The datum an output carries in itself, as data.
fn inline_data(out: &conway::TransactionOutput) -> Option<&PlutusData> {
    match out {
        conway::PseudoTransactionOutput::PostAlonzo(o) => match &o.datum_option {
            Some(conway::PseudoDatumOption::Data(d)) => Some(&d.0),
            _ => None,
        },
        conway::PseudoTransactionOutput::Legacy(_) => None,
    }
}

/// The CIP-20 message in a transaction's metadata, if it has one.
fn note_of(aux: &conway::AuxiliaryData) -> (bool, Option<Vec<String>>) {
    let metadata = match aux {
        conway::AuxiliaryData::Shelley(m) => Some(m),
        conway::AuxiliaryData::ShelleyMa(m) => Some(&m.transaction_metadata),
        conway::AuxiliaryData::PostAlonzo(m) => m.metadata.as_ref(),
    };
    let Some(metadata) = metadata else {
        return (false, None);
    };
    let note = metadata
        .iter()
        .find(|(label, _)| *label == 674)
        .and_then(|(_, m)| {
            let Metadatum::Map(fields) = m else {
                return None;
            };
            fields.iter().find_map(|(k, v)| match (k, v) {
                (Metadatum::Text(k), Metadatum::Array(lines)) if k == "msg" => Some(
                    lines
                        .iter()
                        .filter_map(|l| match l {
                            Metadatum::Text(t) => Some(t.clone()),
                            _ => None,
                        })
                        .collect(),
                ),
                (Metadatum::Text(k), Metadatum::Text(line)) if k == "msg" => {
                    Some(vec![line.clone()])
                }
                _ => None,
            })
        });
    (!metadata.is_empty(), note)
}

fn stake_hash(cred: &StakeCredential) -> Option<&Hash<28>> {
    match cred {
        StakeCredential::AddrKeyhash(h) => Some(h),
        StakeCredential::ScriptHash(_) => None,
    }
}

/// A UTxO row's address, as Koios and the data layer write it: bech32, or
/// base58 for a Byron address, which has no bech32 form (chunk 51, w2#6).
/// Pallas's `FromStr` reads either, and hex.
fn row_address(row: &KoiosRow) -> Result<Address> {
    row.address.parse::<Address>().map_err(|e| {
        anyhow!(
            "UTxO {}#{} has an unreadable address: {e}",
            row.tx_hash,
            row.tx_index
        )
    })
}

/// Whether a UTxO sits at a script's address.
fn at_script(row: &KoiosRow) -> bool {
    matches!(row_address(row), Ok(Address::Shelley(s)) if s.payment().is_script())
}

/// Whether a contract UTxO's datum names one of the account's keys: its 28-byte hash anywhere in the datum's bytes, or
/// in a byte string's value with its chunks joined ([`any_byte_value`]), in whatever role the contract gives it (an
/// owner, a canceller, a seller, a payee). The datum is the row's own, or for one kept by hash the one the transaction
/// carries under that hash. It says the key is named, not whose the UTxO is or what the contract does with it.
///
/// Whoever writes a datum chooses how its bytes are spelled, and the contract reads it as data: a key in chunks is the
/// same key to it (chunk 51, r3a#1's class). The search of the raw bytes can also match where two byte strings meet,
/// which only says it more often.
fn datum_names_key(row: &KoiosRow, carried: &HashMap<String, Vec<u8>>, keys: &Keys) -> bool {
    let inline = row
        .inline_datum
        .as_ref()
        .and_then(|d| hex::decode(&d.bytes).ok());
    let bytes = inline.as_deref().or_else(|| {
        carried
            .get(&row.datum_hash.as_ref()?.to_lowercase())
            .map(Vec::as_slice)
    });
    let names = |b: &[u8]| {
        b.windows(28)
            .any(|w| <[u8; 28]>::try_from(w).is_ok_and(|h| keys.of_hash(&Hash::new(h)).is_some()))
    };
    bytes.is_some_and(|b| names(b) || any_byte_value(b, names))
}

/// Whether `test` holds for a byte string's value in `datum`, its chunks joined: each byte string on its own, never
/// joined to the next. Read token by token in one flat loop, never by a recursive decoder, so it needs no depth limit:
/// the node takes a datum nested past the 128 levels the wallet's decoders stop at, and a field no contract reads can be
/// that deep beside a key that is read.
fn any_byte_value(datum: &[u8], test: impl Fn(&[u8]) -> bool) -> bool {
    let mut d = Decoder::new(datum);
    while d.position() < datum.len() {
        let read = match d.datatype() {
            Ok(Type::Bytes | Type::BytesIndef) => match byte_value(&mut d) {
                Ok(value) if test(&value) => return true,
                read => read.map(drop),
            },
            Ok(Type::Array | Type::ArrayIndef) => d.array().map(drop),
            Ok(Type::Map | Type::MapIndef) => d.map().map(drop),
            Ok(Type::Tag) => d.tag().map(drop),
            Ok(Type::Break) => {
                d.set_position(d.position() + 1);
                Ok(())
            }
            Ok(_) => d.skip(),
            Err(e) => Err(e),
        };
        if read.is_err() {
            return false;
        }
    }
    false
}

/// Whether a contract UTxO keeps its datum by hash and the transaction doesn't carry it. A Plutus spend needs that
/// datum, and the witness set isn't what's signed: a site can leave the datum out of what it shows the wallet and add it
/// after the signature, so what it names can't be read here.
fn datum_left_out(row: &KoiosRow, carried: &HashMap<String, Vec<u8>>) -> bool {
    row.inline_datum.is_none()
        && row
            .datum_hash
            .as_ref()
            .is_some_and(|h| !carried.contains_key(&h.to_lowercase()))
}

/// A byte string's value at `d`'s position: its bytes, or its chunks' joined.
fn byte_value(d: &mut Decoder) -> Result<Vec<u8>, minicbor::decode::Error> {
    let mut value = Vec::new();
    for chunk in d.bytes_iter()? {
        value.extend_from_slice(chunk?);
    }
    Ok(value)
}

/// The most of a fee that's taken as one when working out what leaves a contract: well over what the largest
/// transaction costs. A fee can be set to anything, and a contract's money burned that way is still gone.
const MOST_FEE_ALLOWED: u64 = 10_000_000;

/// What the contract UTxOs hold that doesn't reach the account. Each asset on its own, so ADA paid back can't stand for
/// a token taken. Only what the account comes out ahead counts as reaching it, and the fee comes off as far as the
/// account didn't pay it. Money that stays at the same contract counts as gone: a listing can stay where it is under a
/// new owner's datum. An account that spends more than it gets is credited nothing: ADA is fungible, so its own
/// spending can't be told from the contract's money, and allowing for it would let a site hide the one in the other.
fn released_from_contracts(
    contract: &Amount,
    put_in: &Amount,
    returned: &Amount,
    fee: u64,
) -> Amount {
    let came_in = returned.lovelace.saturating_sub(put_in.lovelace);
    let went_out = put_in.lovelace.saturating_sub(returned.lovelace);
    let tokens = contract
        .tokens
        .iter()
        .filter_map(|(k, q)| {
            let back = returned
                .tokens
                .get(k)
                .unwrap_or(&0)
                .saturating_sub(*put_in.tokens.get(k).unwrap_or(&0));
            let gone = q.saturating_sub(back);
            (gone > 0).then(|| (k.clone(), gone))
        })
        .collect();
    Amount {
        lovelace: contract
            .lovelace
            .saturating_sub(came_in)
            .saturating_sub(fee.min(MOST_FEE_ALLOWED).saturating_sub(went_out)),
        tokens,
    }
}

fn inspect(account: &CardanoAccount, request: &TxRequest) -> Result<Inspection> {
    let flag = network_flag(&request.network)?;
    let network = address_network(flag);
    let network_name = if flag { "preprod" } else { "mainnet" };
    let other_name = if flag { "mainnet" } else { "a test network" };
    let text = request.tx_cbor.trim();
    if text.len() > 2 * MAX_TX_BYTES {
        bail!("The wallet can't read this transaction: it's far larger than Cardano allows.");
    }
    let bytes = hex::decode(text).map_err(|_| anyhow!("The transaction isn't hex."))?;
    one_transaction(&bytes)?;
    let tx = conway::Tx::decode_fragment(&bytes)
        .map_err(|e| anyhow!("The wallet can't read this transaction: {e}"))?;
    let tx_hash = build::tx_id(&bytes)?;
    let body = &tx.transaction_body;
    let keys = keys_of(
        account,
        &request.keys,
        request.stake_index,
        request.governance,
    )?;

    if body
        .network_id
        .is_some_and(|id| (u8::from(id) == 0) != flag)
    {
        bail!("This transaction is for {other_name}, and the wallet is on {network_name}.");
    }

    // Every input the extension could find, by outpoint.
    let found: HashMap<(String, u64), &KoiosRow> = request
        .inputs
        .iter()
        .map(|r| ((r.tx_hash.to_lowercase(), r.tx_index), r))
        .collect();
    let mut signers = BTreeSet::new();
    let mut unknown = Vec::new();
    // Whether an input or collateral was found, and so is this network's (`owner`).
    let mut found_here = false;
    let mut others_sign = 0usize;
    let mut foreign_keys: BTreeSet<Hash<28>> = BTreeSet::new();

    // Who can spend an input: one of our keys, someone else's key, or a
    // script (whose own rules decide, with no key needed). Any of our keys:
    // the ledger takes a stake or DRep key's signature for an address paid
    // to its hash as it takes a payment key's, so a UTxO at any such address
    // (the key's own enterprise address, or the hash under any staking part:
    // 1.7.2's release review, pr358#2) is the account's, and its value and
    // collateral count as such (the 2026-11-02 bounty report: read as a
    // stranger's, a site could take it with the stake key's witness, the
    // prompt showing nothing leaving).
    let mut owner = |row: &KoiosRow| -> Result<Option<Signer>> {
        let address = row_address(row)?;
        // The account's keys are the same on both networks, and a signature
        // says nothing of the network: one over a UTxO on the other network
        // would spend it there. It's never counted, as ours or anyone's. A
        // Byron address's network is its magic's, as an output's is.
        if network_of(&address).map_err(|e| {
            anyhow!(
                "UTxO {}#{} has an unreadable address: {e}",
                row.tx_hash,
                row.tx_index
            )
        })? != network
        {
            bail!(
                "This transaction spends a UTxO on {other_name} ({}#{}), and the wallet is on {network_name}.",
                row.tx_hash,
                row.tx_index
            );
        }
        Ok(match address {
            Address::Shelley(s) => match s.payment() {
                ShelleyPaymentPart::Key(h) => {
                    let signer = keys.of_hash(h);
                    if signer.is_none() {
                        foreign_keys.insert(*h);
                    }
                    signer
                }
                ShelleyPaymentPart::Script(_) => None,
            },
            // A Byron address needs its owner's bootstrap witness, which this
            // wallet never makes: one for each root, the hash the address is of.
            Address::Byron(b) => {
                foreign_keys.insert(b.decode().map_err(|e| anyhow!("{e}"))?.root);
                None
            }
            // No UTxO can sit at a reward address: whoever's, it isn't the account's.
            Address::Stake(_) => {
                foreign_keys.insert(Hash::new([0; 28]));
                None
            }
        })
    };

    // The datums the transaction carries, by hash: a contract UTxO keeping its datum by hash has it here. `tx` has
    // lost the bytes they were written in, which the hash is of. Unreadable this way, there's only less to say: a
    // reading of who a UTxO likely belongs to is never a reason to refuse.
    let minted = conway::MintedTx::decode_fragment(&bytes).ok();
    let carried: HashMap<String, Vec<u8>> = minted
        .as_ref()
        .map(|minted| {
            minted
                .transaction_witness_set
                .plutus_data
                .iter()
                .flat_map(|set| set.iter())
                .map(|d| {
                    (
                        hex::encode(Hasher::<256>::hash(d.raw_cbor()).as_ref()),
                        d.raw_cbor().to_vec(),
                    )
                })
                .collect()
        })
        .unwrap_or_default();
    // Whether the metadata is what the body's hash commits to, from the bytes it was written in, as Transaction details
    // checks it (`decode::metadata_hash_matches`). Unread that way, it's a mismatch wherever there's metadata or a hash
    // of some: the wallet can't say the two agree.
    let metadata_mismatch = match &minted {
        Some(m) => {
            crate::decode::metadata_hash_matches(
                m.transaction_body.auxiliary_data_hash.as_ref(),
                &m.auxiliary_data,
            ) == Some(false)
        }
        None => {
            body.auxiliary_data_hash.is_some() || matches!(tx.auxiliary_data, Nullable::Some(_))
        }
    };

    let mut spent = Amount::default();
    let mut own_inputs = 0usize;
    // The contract UTxOs it spends, whoever's they are: a script's rules decide, and may ask only for one of the
    // account's keys, as an order's cancel or a listing's withdrawal does (a bounty report against 1.8.1).
    let mut contract_held = Amount::default();
    let mut contract_inputs = 0usize;
    let mut names_key = false;
    let mut datum_unseen = false;
    for input in body.inputs.iter() {
        let key = (hex::encode(input.transaction_id), input.index);
        match found.get(&key) {
            Some(row) => {
                found_here = true;
                if let Some(signer) = owner(row)? {
                    signers.insert(signer);
                    spent.add(&Amount::of_row(row)?)?;
                    own_inputs += 1;
                } else if at_script(row) {
                    // What it holds is only shown: never a reason to refuse what the wallet signed before.
                    if let Ok(held) = Amount::of_row(row) {
                        contract_held.add_saturating(&held);
                    }
                    contract_inputs += 1;
                    names_key |= datum_names_key(row, &carried, &keys);
                    datum_unseen |= datum_left_out(row, &carried);
                }
            }
            None => unknown.push(format!("{}#{}", key.0, key.1)),
        }
    }

    let mut collateral = None;
    if let Some(inputs) = &body.collateral {
        let mut put_up = Amount::default();
        let mut own = 0usize;
        for input in inputs.iter() {
            let key = (hex::encode(input.transaction_id), input.index);
            match found.get(&key) {
                Some(row) => {
                    found_here = true;
                    if let Some(signer) = owner(row)? {
                        signers.insert(signer);
                        put_up.add(&Amount::of_row(row)?)?;
                        own += 1;
                    }
                }
                None => unknown.push(format!("{}#{}", key.0, key.1)),
            }
        }
        // What comes back if a contract refuses it: a return to anyone else
        // would hand them the account's collateral (Lace refuses it too).
        let returned = match &body.collateral_return {
            Some(out) => {
                let (address, amount, _, _) = output_parts(out)?;
                if let Ok(a) = Address::from_bytes(&address)
                    && network_of(&a).map_err(|e| {
                        anyhow!("The collateral return has an unreadable address: {e}")
                    })? != network
                {
                    bail!(
                        "If a contract refused this transaction, its collateral would go to an address on {other_name}, and the wallet is on {network_name}."
                    );
                }
                let ours =
                    Address::from_bytes(&address).is_ok_and(|a| keys.own_address(&a).is_some());
                if own > 0 {
                    if !ours {
                        bail!(
                            "If a contract refused this transaction, your collateral would go to someone else, so the wallet won't sign it."
                        );
                    }
                    // Only a spendable return reduces the user's collateral at risk.
                    script_of(out)?;
                }
                ours.then_some(amount.lovelace)
            }
            None => None,
        };
        let at_risk = put_up.lovelace.saturating_sub(returned.unwrap_or(0));
        collateral = Some(CollateralOut {
            own,
            lovelace: put_up.lovelace.to_string(),
            total: body.total_collateral.map(|c| c.to_string()),
            returned_lovelace: returned.map(|r| r.to_string()),
            at_risk: at_risk.to_string(),
        });
    }
    if !tx.success && collateral.as_ref().is_some_and(|c| c.own > 0) {
        bail!(
            "This transaction is marked to fail its contracts, which would take your collateral, so the wallet won't sign it."
        );
    }

    for signer in body.required_signers.iter().flat_map(|s| s.iter()) {
        match keys.of_hash(signer) {
            Some(s) => {
                signers.insert(s);
            }
            None => {
                foreign_keys.insert(*signer);
            }
        }
    }

    // Outputs: the account's own, and everyone else's.
    let contract = get_config(VARIANT, flag)?.contract.wallet_contract_hash;
    let contract_address = wallet_contract(flag, contract);
    let contract_hash = match &contract_address {
        Address::Shelley(s) => *s.payment().as_hash(),
        _ => unreachable!("the wallet contract is a Shelley address"),
    };
    let mut returned = Amount::default();
    let mut paid = Vec::new();
    let mut own_outputs = Vec::new();
    for (i, out) in body.outputs.iter().enumerate() {
        let (address_bytes, amount, inline, hash) = output_parts(out)?;
        let address = Address::from_bytes(&address_bytes)
            .map_err(|e| anyhow!("Output {i} has an unreadable address: {e}"))?;
        // A Byron address counts too: with no network magic, it's mainnet's.
        if network_of(&address).map_err(|e| anyhow!("Output {i} has an unreadable address: {e}"))?
            != network
        {
            bail!(
                "This transaction pays an address on {other_name}, and the wallet is on {network_name}."
            );
        }
        // Bech32, or base58 for a Byron address, as it was given to the user.
        let shown = address.to_string();
        if let Some(path) = keys.own_address(&address) {
            let reference_script = script_of(out)?;
            returned.add(&amount)?;
            own_outputs.push(OwnOutput {
                tx_index: i as u64,
                address: shown,
                role: path.role,
                index: path.index,
                lovelace: amount.lovelace.to_string(),
                tokens: amount.tokens_out(),
                inline_datum: inline,
                datum_hash: hash,
                reference_script,
            });
            continue;
        }
        let script = matches!(&address, Address::Shelley(s) if s.payment().is_script());
        // The contract is its script's address. A key address whose key hash
        // is those same 28 bytes is no contract, only a key no one holds:
        // what's paid there is burned (chunk 51, w2#2).
        let seedelf = match &address {
            Address::Shelley(s)
                if s.payment().is_script() && *s.payment().as_hash() == contract_hash =>
            {
                Some(
                    if hash.is_some() {
                        // A datum kept by hash (chunk 51, r2sign#1): no Seedelf Wallet reads a payment's register from
                        // anywhere but its inline datum, so none ever finds or spends it. Whatever the witness set
                        // carries for it isn't read: an output's datum may never reach the chain (the ledger takes
                        // the transaction without it), so who can take what's paid is the preimage's to decide, and
                        // that may be the site's alone.
                        "hash"
                    } else {
                        match spender(inline_data(out)) {
                            // Its register's owner's, but beside a reference script no Seedelf Wallet spends it yet,
                            // and the private balance leaves it out: never read as a Seedelf payment (chunk 51,
                            // l3sign#1).
                            Spender::Owner if carries_script(out) => "script-ref",
                            Spender::Owner => "register",
                            Spender::Anyone => "none",
                            Spender::Nobody => "dead",
                        }
                    }
                    .to_string(),
                )
            }
            _ => None,
        };
        // The points of a register only its key's holder can spend, as the contract reads them ([`register_fields`]).
        let register = match seedelf.as_deref() {
            Some("register" | "script-ref") => {
                inline_data(out)
                    .and_then(register_fields)
                    .map(|(g, u)| PaidRegister {
                        generator: hex::encode(g),
                        public_value: hex::encode(u),
                    })
            }
            _ => None,
        };
        paid.push(Paid {
            tx_index: i as u64,
            address: shown,
            lovelace: amount.lovelace.to_string(),
            tokens: amount.tokens_out(),
            datum: if inline.is_some() {
                Some("inline".into())
            } else {
                hash.map(|_| "hash".into())
            },
            script,
            seedelf,
            register,
            own_payment_key: keys.has_payment_key(&address),
        });
    }

    // What the account puts in from its staking: its rewards, and its stake
    // key's deposit back. Neither is in a UTxO, and either can leave in the
    // outputs as any of its ADA can.
    let mut staking = 0u64;
    let add_staking = |staking: u64, lovelace: u64| {
        staking
            .checked_add(lovelace)
            .ok_or_else(|| anyhow!("an ADA amount overflows"))
    };

    // A script's rewards withdrawn, and a script's deposits back: a contract's money, as a contract UTxO's is, which
    // its rules may let one of the account's keys release (a bounty report against 1.11.0). A script's withdrawal of
    // zero, as many contracts make, adds nothing.
    let mut contract_staking = 0u64;
    let mut paid_scripts = Vec::new();
    let mut certificates = Vec::new();
    for cert in body.certificates.iter().flat_map(|c| c.iter()) {
        use conway::Certificate as C;
        let (cred, mut c, witnessed) = match cert {
            C::StakeRegistration(cred) => (Some(cred), cert_kind("register"), false),
            C::StakeDeregistration(cred) => (Some(cred), cert_kind("unregister"), true),
            C::StakeDelegation(cred, pool) => (
                Some(cred),
                Cert {
                    pool: Some(pool_id(pool)),
                    ..cert_kind("delegate")
                },
                true,
            ),
            C::Reg(cred, deposit) => (
                Some(cred),
                Cert {
                    deposit: Some(deposit.to_string()),
                    ..cert_kind("register")
                },
                true,
            ),
            C::UnReg(cred, refund) => (
                Some(cred),
                Cert {
                    refund: Some(refund.to_string()),
                    ..cert_kind("unregister")
                },
                true,
            ),
            C::VoteDeleg(cred, drep) => (
                Some(cred),
                Cert {
                    drep: Some(drep_id(drep)),
                    ..cert_kind("vote")
                },
                true,
            ),
            C::StakeVoteDeleg(cred, pool, drep) => (
                Some(cred),
                Cert {
                    pool: Some(pool_id(pool)),
                    drep: Some(drep_id(drep)),
                    ..cert_kind("delegate-vote")
                },
                true,
            ),
            C::StakeRegDeleg(cred, pool, deposit) => (
                Some(cred),
                Cert {
                    pool: Some(pool_id(pool)),
                    deposit: Some(deposit.to_string()),
                    ..cert_kind("register-delegate")
                },
                true,
            ),
            C::VoteRegDeleg(cred, drep, deposit) => (
                Some(cred),
                Cert {
                    drep: Some(drep_id(drep)),
                    deposit: Some(deposit.to_string()),
                    ..cert_kind("register-vote")
                },
                true,
            ),
            C::StakeVoteRegDeleg(cred, pool, drep, deposit) => (
                Some(cred),
                Cert {
                    pool: Some(pool_id(pool)),
                    drep: Some(drep_id(drep)),
                    deposit: Some(deposit.to_string()),
                    ..cert_kind("register-delegate-vote")
                },
                true,
            ),
            C::PoolRegistration {
                operator,
                pool_owners,
                reward_account,
                ..
            } => {
                // An owner's stake is the pool's pledge, and it earns an
                // owner no rewards: the pool's reward account gets them.
                // The stake key signing for anything else in the
                // transaction would sign for this too.
                if pool_owners.contains(&keys.stake) {
                    bail!(
                        "This transaction makes your stake key an owner of stake pool {}: your stake would count as its pledge, and the rewards it earns would go to the pool's reward account, not to you. The wallet won't sign it.",
                        pool_id(operator)
                    );
                }
                // Its reward account takes no signature of its key's, so it
                // can be another of the wallet's stake keys, which signing
                // ties to the account: the extension is told it, as the stake
                // key the certificate names (1.5.0's last review, L1). Told
                // only: it signs nothing, so it stays out of the signers.
                let reward_key = match Address::from_bytes(reward_account) {
                    Ok(Address::Stake(s)) => match s.payload() {
                        StakePayload::Stake(h) => Some(hex::encode(h)),
                        StakePayload::Script(h) => {
                            paid_scripts.push(hex::encode(h));
                            None
                        }
                    },
                    _ => None,
                };
                (
                    None,
                    Cert {
                        pool: Some(pool_id(operator)),
                        pool_action: Some("register".into()),
                        credential: reward_key,
                        ..cert_kind("pool")
                    },
                    true,
                )
            }
            C::PoolRetirement(pool, _) => (
                None,
                Cert {
                    pool: Some(pool_id(pool)),
                    pool_action: Some("retire".into()),
                    ..cert_kind("pool")
                },
                true,
            ),
            C::AuthCommitteeHot(cold, _) | C::ResignCommitteeCold(cold, _) => {
                // The member's cold credential signs: a key this wallet doesn't
                // hold, or a script, which no key signs for (chunk 51, w2#1).
                if matches!(cold, StakeCredential::AddrKeyhash(_)) {
                    others_sign += 1;
                }
                certificates.push(cert_kind("committee"));
                continue;
            }
            C::RegDRepCert(..) | C::UnRegDRepCert(..) | C::UpdateDRepCert(..) => {
                // A DRep's own: the account's, when governance was granted and
                // it's the account's DRep key (`3/0`), or someone else's, or a
                // script's. Its retirement brings a deposit back, which is the
                // account's under any of its keys (a DRep registered elsewhere
                // under the stake key, say): that key's witness, given for
                // something else, retires it all the same (a bounty report
                // against 1.11.0). Registering or updating one is the account's
                // under `3/0` with governance alone: that's what a site is given
                // governance for (CIP-95).
                let (drep_cred, action, deposit, refund, anchor) = match cert {
                    C::RegDRepCert(cred, deposit, anchor) => {
                        (cred, "register", Some(*deposit), None, anchor_url(anchor))
                    }
                    C::UnRegDRepCert(cred, refund) => (cred, "retire", None, Some(*refund), None),
                    C::UpdateDRepCert(cred, anchor) => {
                        (cred, "update", None, None, anchor_url(anchor))
                    }
                    _ => unreachable!("matched above"),
                };
                let key = match drep_cred {
                    StakeCredential::AddrKeyhash(h) => Some(*h),
                    StakeCredential::ScriptHash(_) => None,
                };
                let mut c = Cert {
                    drep_action: Some(action.into()),
                    drep: Some(drep_of_credential(drep_cred)),
                    deposit: deposit.map(|d| d.to_string()),
                    refund: refund.map(|r| r.to_string()),
                    anchor,
                    ..cert_kind("drep")
                };
                let ours = |h: Hash<28>| match refund {
                    Some(_) => keys.of_hash(&h),
                    None => (keys.drep == Some(h)).then_some(Signer::Drep),
                };
                match key.map(|h| (h, ours(h))) {
                    Some((_, Some(signer))) => {
                        c.own = true;
                        signers.insert(signer);
                        // Retiring returns the deposit to the account, as an
                        // unregistration's does.
                        if let Some(refund) = refund {
                            staking = add_staking(staking, refund)?;
                        }
                    }
                    Some((h, None)) => {
                        foreign_keys.insert(h);
                    }
                    // A script DRep's deposit back is the contract's money.
                    None => contract_staking = contract_staking.saturating_add(refund.unwrap_or(0)),
                }
                certificates.push(c);
                continue;
            }
        };
        let hash = cred.and_then(stake_hash);
        c.credential = hash.map(hex::encode).or(c.credential.take());
        // A deregistration's deposit back is the account's under any of its keys, not its stake key alone: the ledger
        // takes a key's witness for a stake credential of its hash whatever the wallet uses the key for, so one given
        // for something else (spending one of its UTxOs) stops it too (a bounty report against 1.11.0, #358's mirror).
        // Anything else is the account's under its stake key alone, as it always was: a key whose witness only this
        // certificate asks for never signs to register or delegate staking the wallet can't show or undo.
        let signer = match cert {
            C::UnReg(..) | C::StakeDeregistration(_) => hash.and_then(|h| keys.of_hash(h)),
            _ => hash.filter(|h| **h == keys.stake).map(|_| Signer::Stake),
        };
        match (cred, hash, signer) {
            (_, Some(_), Some(signer)) => {
                c.own = true;
                if witnessed {
                    signers.insert(signer);
                }
            }
            (_, Some(h), None) if witnessed => {
                foreign_keys.insert(*h);
            }
            // A key's registration that needs no signature (Shelley's certificate 0).
            (_, Some(_), None) => {}
            // A script's stake credential: its script decides, and no key signs
            // for it, as for a script's zero withdrawal (chunk 51, w2#1). Its
            // deposit back is the contract's money. An old deregistration
            // doesn't say its deposit, which the wallet can't read for a script.
            (Some(StakeCredential::ScriptHash(_)), None, _) => {
                if let C::UnReg(_, refund) = cert {
                    contract_staking = contract_staking.saturating_add(*refund);
                }
            }
            // A pool's, which its operator signs with a key this wallet doesn't hold.
            (_, None, _) => others_sign += 1,
        }
        if c.own {
            match cert {
                // Its refund is the deposit the key paid when it registered,
                // which the certificate doesn't say: the extension reads it
                // (`stake_deposit`), and it's counted as Conway's UnReg says
                // its own. Without it, what the account puts in can't be
                // counted. The wallet's own staking writes Conway's. It's the
                // stake key's deposit alone: under another of the account's
                // keys, the deposit is unknown, and refused the same way.
                C::StakeDeregistration(_) => match (signer, request.stake_deposit) {
                    (Some(Signer::Stake), Some(deposit)) => {
                        staking = add_staking(staking, deposit)?;
                        c.refund = Some(deposit.to_string());
                    }
                    _ => bail!(
                        "This transaction stops your staking with an old kind of certificate that doesn't say how much deposit comes back, so the wallet can't show where it goes and won't sign it."
                    ),
                },
                C::UnReg(_, refund) => staking = add_staking(staking, *refund)?,
                _ => {}
            }
        }
        certificates.push(c);
    }

    let mut withdrawals = Vec::new();
    for (account_bytes, amount) in body.withdrawals.iter().flat_map(|w| w.iter()) {
        let address = Address::from_bytes(account_bytes)
            .map_err(|e| anyhow!("A withdrawal's reward address is unreadable: {e}"))?;
        let (own, bech32) = match &address {
            Address::Stake(s) => {
                if s.network() != network {
                    bail!(
                        "This transaction withdraws from {other_name}, and the wallet is on {network_name}."
                    );
                }
                let own = match s.payload() {
                    // Any of the account's keys, as for a stake certificate: rewards
                    // under its payment or DRep key are the account's too, and the
                    // key's witness withdraws them whatever it was given for.
                    StakePayload::Stake(h) => match keys.of_hash(h) {
                        Some(signer) => {
                            signers.insert(signer);
                            staking = add_staking(staking, *amount)?;
                            true
                        }
                        None => {
                            foreign_keys.insert(*h);
                            false
                        }
                    },
                    // A script's: the "withdraw zero" many contracts use, no key
                    // needed. Anything more is the contract's money.
                    StakePayload::Script(_) => {
                        contract_staking = contract_staking.saturating_add(*amount);
                        false
                    }
                };
                (own, address.to_string())
            }
            _ => bail!("A withdrawal isn't from a reward address."),
        };
        withdrawals.push(Withdrawal {
            address: bech32,
            lovelace: amount.to_string(),
            own,
        });
    }

    // A proposal's deposit leaves with the account's UTxOs, counted in what it
    // spends, and goes back to the reward account it names when the action
    // ends: said here, never refused for being someone else's, which is legal
    // and the user's to sign. The other network's is refused, as the ledger
    // refuses it (ProposalProcedureNetworkIdMismatch).
    let mut proposals = Vec::new();
    for proposal in body.proposal_procedures.iter().flat_map(|p| p.iter()) {
        let address = Address::from_bytes(&proposal.reward_account)
            .map_err(|e| anyhow!("A proposal's reward address is unreadable: {e}"))?;
        let Address::Stake(s) = &address else {
            bail!("A proposal's deposit doesn't go back to a reward address.");
        };
        if s.network() != network {
            bail!(
                "This transaction's proposal returns its deposit on {other_name}, and the wallet is on {network_name}."
            );
        }
        let key = match s.payload() {
            StakePayload::Stake(h) => Some(*h),
            StakePayload::Script(h) => {
                paid_scripts.push(hex::encode(h));
                None
            }
        };
        // A treasury withdrawal's payees, by key, on either network: the
        // ledger refuses the other's (TreasuryWithdrawalsNetworkIdMismatch),
        // and these only tell the extension whose keys they are, so none is
        // refused here.
        let recipients = match &proposal.gov_action {
            conway::GovAction::TreasuryWithdrawals(payments, _) => payments
                .iter()
                .filter_map(|(account, _)| match Address::from_bytes(account) {
                    Ok(Address::Stake(s)) => match s.payload() {
                        StakePayload::Stake(h) => Some(hex::encode(h)),
                        StakePayload::Script(h) => {
                            paid_scripts.push(hex::encode(h));
                            None
                        }
                    },
                    _ => None,
                })
                .collect(),
            _ => Vec::new(),
        };
        proposals.push(Proposal {
            action: crate::decode::action_kind(&proposal.gov_action).to_string(),
            deposit: proposal.deposit.to_string(),
            address: address.to_string(),
            own: key == Some(keys.stake),
            credential: key.map(hex::encode),
            recipients,
        });
    }

    let mut votes = 0;
    let mut own_votes = 0;
    let mut own_ballots = Vec::new();
    for (voter, procedures) in body.voting_procedures.iter().flat_map(|v| v.iter()) {
        votes += procedures.len();
        match voter {
            conway::Voter::ConstitutionalCommitteeScript(_) | conway::Voter::DRepScript(_) => {}
            // The account's own DRep, when governance was granted.
            conway::Voter::DRepKey(h) if keys.drep == Some(*h) => {
                own_votes += procedures.len();
                for (action, procedure) in procedures.iter() {
                    own_ballots.push(Ballot {
                        tx_hash: action.transaction_id.to_string(),
                        index: action.action_index,
                        vote: match procedure.vote {
                            conway::Vote::Yes => "yes",
                            conway::Vote::No => "no",
                            conway::Vote::Abstain => "abstain",
                        }
                        .into(),
                    });
                }
                signers.insert(Signer::Drep);
            }
            conway::Voter::ConstitutionalCommitteeKey(h)
            | conway::Voter::DRepKey(h)
            | conway::Voter::StakePoolKey(h) => {
                foreign_keys.insert(*h);
            }
        }
    }

    let mut mint = Amount::default();
    let mut burn = Amount::default();
    for (policy, names) in body.mint.iter().flat_map(|m| m.iter()) {
        for (name, q) in names.iter() {
            let q = i64::from(q);
            let target = if q > 0 { &mut mint } else { &mut burn };
            target.add_token(policy.to_vec(), name.to_vec(), u128::from(q.unsigned_abs()))?;
        }
    }
    let (_, minted) = difference(&burn, &mint);

    let (metadata, note) = match &tx.auxiliary_data {
        Nullable::Some(aux) => note_of(aux),
        _ => (false, None),
    };
    let witnesses = &tx.transaction_witness_set;
    // Redeemers are what run Plutus scripts. A script data hash alone only
    // covers datums in the witness set, as a DEX order's is: nothing runs.
    let scripts = witnesses.redeemer.is_some();

    // A payment key's signature spends every UTxO under that key, one the
    // wallet couldn't find too, whatever partialSign says: the account's own
    // that isn't on chain yet (a Send's change, a top-up) is one. So does
    // the DRep key's, for anything at an address paid to its hash: its own
    // enterprise address, which `signData` names it by (CIP-95), or the hash
    // under any staking part. The stake key's spends what's at an address
    // paid to its hash too, but no wallet hands one out or pays it, so one
    // there the wallet can't find is one its data source left out: it still
    // signs over those, as a site's delegation paid from a UTxO not on chain
    // yet needs (chunk 29), and found ones are the account's (`owner`).
    let payment_signs = signers
        .iter()
        .any(|s| matches!(s, Signer::Payment(_) | Signer::Drep));
    if let (Some(first), true) = (unknown.first(), payment_signs) {
        bail!(match unknown.len() {
            1 => format!(
                "This transaction spends a UTxO the wallet can't find yet ({first}). It could be yours and not on chain yet, and signing would let it be spent, so the wallet won't sign it. Try again once it's on chain."
            ),
            n => format!(
                "This transaction spends {n} UTxOs the wallet can't find yet ({first} and {} more). They could be yours and not on chain yet, and signing would let them be spent, so the wallet won't sign it. Try again once they're on chain.",
                n - 1
            ),
        });
    }

    // A signature says nothing of the network, and nor does a certificate or
    // a required signer: the rest of the transaction must. An output, a
    // withdrawal and a network ID each name one, checked above, and the
    // ledger refuses them on any other; an input found was this network's.
    // With none of them, it could be the other network's, its inputs and fee
    // someone's there, and the stake key, the same on both (only it signs
    // over inputs the wallet can't find), would delegate, vote or deregister
    // the account's stake there (launch review, Still open #5).
    let tied = body.network_id.is_some()
        || !body.outputs.is_empty()
        || body.withdrawals.is_some()
        || found_here;
    if !tied && !signers.is_empty() {
        bail!(
            "Nothing in this transaction ties it to {network_name}: it pays no one, withdraws nothing, names no network and spends nothing the wallet can find. Your stake key is the same on every network, so its signature could change your staking on {other_name}. The wallet won't sign it."
        );
    }

    let put_in = Amount {
        lovelace: add_staking(spent.lovelace, staking)?,
        ..spent.clone()
    };
    let (net, net_tokens) = difference(&put_in, &returned);
    // What leaves a contract is what its UTxOs hold and what its staking puts in, rewards and deposits back: none of it
    // is in a UTxO the transaction spends, so with none spent, a script's withdrawal alone read as nothing released
    // (a bounty report against 1.11.0). `contract_held` stays the UTxOs' alone, as the window's note counts them.
    let contract_money = Amount {
        lovelace: contract_held.lovelace.saturating_add(contract_staking),
        ..contract_held.clone()
    };
    let released = released_from_contracts(&contract_money, &put_in, &returned, body.fee);
    // A required signer is how a Plutus script sees a signature. A datum that names the account's key covers a contract
    // that takes another proof of the owner, which needs no required signer: the owner's own input being spent, or a
    // withdrawal, a certificate or a vote of the owner's key (1.9.0's release review, critic#1). And a contract input,
    // or a script's withdrawal or deposit back, in a body with no script data hash can only be a native script's, which
    // takes the witness alone: Plutus needs a redeemer to run, and so the hash, and the body is what's signed. The
    // witness set isn't, so a site can leave a native script out of what it shows the wallet and add it after, and
    // nothing here reads one. A datum kept by hash that the transaction leaves out is the same: the contract reads it,
    // the wallet can't, so it may be what names the account's key.
    let key_releases = names_key
        || datum_unseen
        || body
            .required_signers
            .iter()
            .flat_map(|s| s.iter())
            .any(|h| keys.of_hash(h).is_some())
        || ((contract_inputs > 0 || contract_staking > 0) && body.script_data_hash.is_none());
    others_sign += foreign_keys.len();
    let complete = others_sign == 0 && unknown.is_empty();
    let summary = TxSummary {
        tx_hash: hex::encode(tx_hash),
        fee: body.fee.to_string(),
        net_lovelace: net.to_string(),
        net_tokens,
        spent_lovelace: spent.lovelace.to_string(),
        returned_lovelace: returned.lovelace.to_string(),
        staking_lovelace: staking.to_string(),
        own_inputs,
        paid,
        own_outputs,
        mint: minted,
        certificates,
        withdrawals,
        collateral,
        scripts,
        reference_inputs: body.reference_inputs.as_ref().map_or(0, |r| r.len()),
        votes,
        own_votes,
        own_ballots,
        proposals,
        donation: body.donation.map(|d| u64::from(d).to_string()),
        note,
        metadata,
        metadata_mismatch,
        valid_from: body.validity_interval_start,
        valid_until: body.ttl,
        signs: signers.iter().map(signer_name).collect(),
        unknown_inputs: unknown,
        paid_scripts: {
            paid_scripts.sort();
            paid_scripts.dedup();
            paid_scripts
        },
        contract_inputs,
        contract_lovelace: contract_held.lovelace.to_string(),
        contract_tokens: contract_held.tokens_out(),
        released_lovelace: released.lovelace.to_string(),
        released_tokens: released.tokens_out(),
        key_releases,
        names_key,
        others_sign,
        complete,
    };
    Ok(Inspection {
        summary,
        signers,
        tx_hash,
    })
}

/// A DRep's ID, from the credential it registers under.
fn drep_of_credential(cred: &StakeCredential) -> String {
    drep_id(&match cred {
        StakeCredential::AddrKeyhash(h) => conway::DRep::Key(*h),
        StakeCredential::ScriptHash(h) => conway::DRep::Script(*h),
    })
}

/// A certificate's anchor address as the prompt shows it: text only, with
/// control and bidi characters out (C14).
fn anchor_url(anchor: &Nullable<conway::Anchor>) -> Option<String> {
    match anchor {
        Nullable::Some(a) => Some(
            a.url
                .chars()
                .filter(|c| !c.is_control() && !is_bidi(*c))
                .collect(),
        ),
        _ => None,
    }
}

fn is_bidi(c: char) -> bool {
    matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}')
}

fn cert_kind(kind: &str) -> Cert {
    Cert {
        kind: kind.to_string(),
        ..Cert::default()
    }
}

/// What a dApp's transaction does to the public account, for the prompt.
/// Refuses one for the other network, one it can't read, and one the wallet
/// won't sign whatever the user says.
pub fn inspect_tx(account: &CardanoAccount, request: &TxRequest) -> Result<TxSummary> {
    Ok(inspect(account, request)?.summary)
}

/// The account's signatures on a dApp's transaction, as CIP-30's
/// `transaction_witness_set` (vkey witnesses only), and the summary it was
/// signed against.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Signed {
    pub witness_set: String,
    pub summary: TxSummary,
}

/// Signs a dApp's transaction with every key of the account's it needs.
/// Without `partial_sign`, refuses one that needs anyone else's signature
/// too, or spends a UTxO the wallet couldn't find (CIP-30's
/// `ProofGeneration`), as it does one with nothing of the account's to sign.
/// With it too, a payment key never signs one that spends a UTxO the wallet
/// couldn't find ([`inspect_tx`] refuses it).
pub fn sign_tx(account: &CardanoAccount, request: &TxRequest) -> Result<Signed> {
    let Inspection {
        summary,
        signers,
        tx_hash,
    } = inspect(account, request)?;
    if signers.is_empty() {
        bail!("Nothing in this transaction is this account's to sign.");
    }
    if !request.partial_sign && !summary.complete {
        bail!(
            "This transaction needs signatures the wallet can't give: it spends or is signed for by keys that aren't this account's."
        );
    }
    let mut witnesses = Vec::new();
    for signer in &signers {
        let key = match signer {
            Signer::Payment(p) => {
                let role = if p.role == 0 {
                    Role::Receive
                } else {
                    Role::Change
                };
                account.private_key(role, p.index)?
            }
            Signer::Stake => account.private_key(Role::Staking, request.stake_index)?,
            Signer::Drep => account.private_key(Role::Drep, 0)?,
        }
        .to_ed25519_private_key();
        let signature = key.sign(tx_hash);
        witnesses.push((key.public_key(), signature));
    }
    // Written the way the transaction writes its sets, so a dApp merging it
    // in keeps one style.
    let tagged = uses_set_tags(&hex::decode(request.tx_cbor.trim())?);
    let witness_set = cbor(|e| {
        e.map(1)?.u8(0)?;
        if tagged {
            e.tag(minicbor::data::Tag::new(258))?;
        }
        e.array(witnesses.len() as u64)?;
        for (public, signature) in &witnesses {
            e.array(2)?
                .bytes(public.as_ref())?
                .bytes(signature.as_ref())?;
        }
        Ok(())
    });
    Ok(Signed {
        witness_set: hex::encode(witness_set),
        summary,
    })
}

/// The raw bytes of the next CBOR item.
fn raw_item<'b>(d: &mut minicbor::Decoder<'b>) -> Result<&'b [u8]> {
    let start = d.position();
    d.skip()
        .map_err(|e| anyhow!("the transaction isn't valid CBOR: {e}"))?;
    Ok(&d.input()[start..d.position()])
}

/// Whether a list or map of `count` items (`None`: indefinite) ends before
/// its next item, `read` of them in: its count is reached, or a break is
/// next, which this reads. The ledger reads either length, and so does the
/// wallet (chunk 51, gap-g8#5), a redeemer's own lists too
/// (`decode::redeemers`; sign#2).
pub(crate) fn at_end(d: &mut minicbor::Decoder, count: Option<u64>, read: u64) -> Result<bool> {
    if let Some(count) = count {
        return Ok(read == count);
    }
    let next = d
        .datatype()
        .map_err(|e| anyhow!("the transaction isn't valid CBOR: {e}"))?;
    if next == Type::Break {
        d.set_position(d.position() + 1);
    }
    Ok(next == Type::Break)
}

/// A map's `(key, raw value)` entries, keys as numbers, of either length.
fn raw_map<'b>(d: &mut minicbor::Decoder<'b>) -> Result<Vec<(u64, &'b [u8])>> {
    let entries = d
        .map()
        .map_err(|e| anyhow!("a witness set is a map: {e}"))?;
    // Not sized by `entries`: whoever wrote the bytes chose it, and a huge
    // one would abort WebAssembly. Each entry needs bytes to be read.
    let mut out = Vec::new();
    while !at_end(d, entries, out.len() as u64)? {
        let key = d
            .u64()
            .map_err(|e| anyhow!("a witness set's keys are numbers: {e}"))?;
        out.push((key, raw_item(d)?));
    }
    Ok(out)
}

/// The vkey witnesses in a witness set's key 0, each raw, and whether the
/// list is a tagged set (`#6.258`). The list is of either length.
fn raw_vkeys(value: &[u8]) -> Result<(bool, Vec<&[u8]>)> {
    let mut d = minicbor::Decoder::new(value);
    let tagged = d.datatype().ok() == Some(minicbor::data::Type::Tag);
    if tagged {
        d.tag().map_err(|e| anyhow!("bad witness tag: {e}"))?;
    }
    let n = d
        .array()
        .map_err(|e| anyhow!("vkey witnesses are a list: {e}"))?;
    let mut items = Vec::new();
    while !at_end(&mut d, n, items.len() as u64)? {
        items.push(raw_item(&mut d)?);
    }
    Ok((tagged, items))
}

/// A whole transaction with `witness_set` (CIP-30's, vkey witnesses only,
/// as [`sign_tx`] makes) added to its own witness set, for the wallet to
/// submit a transaction someone else built (a session's swap).
///
/// Everything else is copied byte for byte: the body, so the transaction's
/// id is unchanged, and the witness set's other entries, so a datum the
/// builder put there still has the hash its output names. Witnesses already
/// there stay; one for the same key isn't added twice. The transaction's list
/// and its witness set are read in either length, as the ledger reads them,
/// and written with definite ones, which the id doesn't cover (chunk 51,
/// gap-g8#5).
pub fn attach_witnesses(tx_cbor: &str, witness_set: &str) -> Result<String> {
    let tx = hex::decode(tx_cbor.trim())?;
    let added = hex::decode(witness_set.trim())?;
    // One transaction and nothing after it (chunk 51, sign#1).
    one_transaction(&tx)?;
    check_nesting(&added)?;

    let mut d = minicbor::Decoder::new(&tx);
    let four = || anyhow!("a transaction is a list of four: body, witnesses, validity, metadata");
    let items = d
        .array()
        .map_err(|e| anyhow!("a transaction is a list: {e}"))?;
    if items.is_some_and(|n| n != 4) {
        return Err(four());
    }
    let body = raw_item(&mut d)?;
    let mut own = raw_map(&mut d)?;
    // The validity flag and the metadata, as they were.
    let start = d.position();
    raw_item(&mut d)?;
    raw_item(&mut d)?;
    let rest = &tx[start..d.position()];
    if items.is_none() && !at_end(&mut d, None, 4)? {
        return Err(four());
    }

    let new_vkeys = {
        let mut a = minicbor::Decoder::new(&added);
        let entries = raw_map(&mut a)?;
        match entries.as_slice() {
            [(0, value)] => raw_vkeys(value)?.1,
            _ => bail!("the signatures to add are a witness set of vkey witnesses only"),
        }
    };

    let tagged_default = uses_set_tags(&tx);
    let (tagged, mut vkeys) = match own.iter().find(|(k, _)| *k == 0) {
        Some((_, value)) => raw_vkeys(value)?,
        None => (tagged_default, Vec::new()),
    };
    // A witness is [vkey, signature]; the same vkey signs once.
    let vkey_of = |raw: &[u8]| -> Result<Vec<u8>> {
        let mut w = minicbor::Decoder::new(raw);
        w.array()
            .map_err(|e| anyhow!("a vkey witness is a pair: {e}"))?;
        Ok(w.bytes()
            .map_err(|e| anyhow!("a vkey witness starts with its key: {e}"))?
            .to_vec())
    };
    let mut seen: BTreeSet<Vec<u8>> = vkeys.iter().map(|w| vkey_of(w)).collect::<Result<_>>()?;
    for w in new_vkeys {
        if seen.insert(vkey_of(w)?) {
            vkeys.push(w);
        }
    }
    let vkey_list = cbor(|e| {
        if tagged {
            e.tag(minicbor::data::Tag::new(258))?;
        }
        e.array(vkeys.len() as u64)?;
        for w in &vkeys {
            e.writer_mut().extend_from_slice(w);
        }
        Ok(())
    });
    own.retain(|(k, _)| *k != 0);
    own.push((0, &vkey_list));
    own.sort_by_key(|(k, _)| *k);

    let out = cbor(|e| {
        e.array(4)?;
        e.writer_mut().extend_from_slice(body);
        e.map(own.len() as u64)?;
        for (key, value) in &own {
            e.u64(*key)?;
            e.writer_mut().extend_from_slice(value);
        }
        e.writer_mut().extend_from_slice(rest);
        Ok(())
    });
    Ok(hex::encode(out))
}

/// Whether a transaction writes its inputs as a tagged set (`#6.258`), as
/// Conway allows and newer tools do.
fn uses_set_tags(tx: &[u8]) -> bool {
    let mut d = minicbor::Decoder::new(tx);
    let found = (|| -> Result<bool, minicbor::decode::Error> {
        d.array()?;
        let entries = d.map()?.unwrap_or(u64::MAX);
        for _ in 0..entries {
            if d.u64()? == 0 {
                return Ok(d.datatype()? == minicbor::data::Type::Tag);
            }
            d.skip()?;
        }
        Ok(false)
    })();
    found.unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Signing data (CIP-8, as CIP-30's signData)
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DataRequest {
    pub network: String,
    pub keys: Vec<KeyPath>,
    /// The address to sign with: its bytes in hex, or bech32.
    pub address: String,
    /// Hex.
    #[serde(default)]
    pub payload: String,
    /// The stake key's index, as `TxRequest`'s.
    #[serde(default)]
    pub stake_index: u32,
    /// The site was given governance (CIP-95): it may name the account's
    /// DRep, as its ID or as the enterprise address of its key, to sign with
    /// the DRep key `3/0`.
    #[serde(default)]
    pub governance: bool,
}

/// Which of the account's keys an address signs data with.
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DataSigner {
    /// The address, in bech32.
    pub address: String,
    /// "payment" (then `role` and `index`), "stake" or "drep".
    pub key: String,
    pub role: Option<u32>,
    pub index: Option<u32>,
}

fn parse_address(text: &str) -> Result<Address> {
    let text = text.trim();
    Address::from_bech32(text)
        .or_else(|_| Address::from_hex(text))
        .map_err(|_| anyhow!("That isn't an address."))
}

/// What data is signed for: an address, or (with governance) the
/// account's DRep, by its key hash.
enum DataFor {
    Address(Address),
    Drep(Hash<28>),
}

impl DataFor {
    /// The bytes the COSE header's `address` carries: the address's, or for
    /// a DRep its key hash, as Lace writes it.
    fn header_bytes(&self) -> Vec<u8> {
        match self {
            DataFor::Address(a) => a.to_vec(),
            DataFor::Drep(h) => h.to_vec(),
        }
    }

    fn shown(&self) -> String {
        match self {
            DataFor::Address(a) => a.to_string(),
            DataFor::Drep(h) => drep_id(&conway::DRep::Key(*h)),
        }
    }
}

/// A DRep ID as a site may give it to `signData` (CIP-95): its key hash in
/// hex, or any ID `parse_drep` reads (CIP-129's `drep1…`, CIP-105's
/// `drep_vkh1…` and its deprecated `drep1…`). A script DRep is no key's.
fn drep_key_of(text: &str) -> Option<Hash<28>> {
    let text = text.trim();
    if text.len() == 56 && text.bytes().all(|b| b.is_ascii_hexdigit()) {
        let bytes: [u8; 28] = hex::decode(text).ok()?.try_into().ok()?;
        return Some(Hash::new(bytes));
    }
    match seedelf_core::staking::parse_drep(text).ok()? {
        conway::DRep::Key(h) => Some(h),
        _ => None,
    }
}

fn data_key(account: &CardanoAccount, request: &DataRequest) -> Result<Option<(DataFor, Signer)>> {
    let flag = network_flag(&request.network)?;
    let keys = keys_of(
        account,
        &request.keys,
        request.stake_index,
        request.governance,
    )?;
    // The account's DRep, by its ID (CIP-95): only with governance granted.
    if let Some(h) = drep_key_of(&request.address) {
        return Ok((keys.drep == Some(h)).then_some((DataFor::Drep(h), Signer::Drep)));
    }
    let address = parse_address(&request.address)?;
    if address
        .network()
        .is_some_and(|n| n != address_network(flag))
    {
        return Ok(None);
    }
    let signer = match &address {
        // The enterprise address of the DRep key, as Lace and GovTool name
        // the DRep to sign with (CIP-95): the key hash is what's signed for.
        Address::Shelley(s)
            if matches!(s.delegation(), ShelleyDelegationPart::Null)
                && matches!(s.payment(), ShelleyPaymentPart::Key(h) if keys.drep == Some(*h)) =>
        {
            let ShelleyPaymentPart::Key(h) = s.payment() else {
                unreachable!("matched above")
            };
            return Ok(Some((DataFor::Drep(*h), Signer::Drep)));
        }
        Address::Shelley(s) => match s.payment() {
            ShelleyPaymentPart::Key(h) => keys.payment.get(h).copied().map(Signer::Payment),
            ShelleyPaymentPart::Script(_) => None,
        },
        Address::Stake(s) => match s.payload() {
            StakePayload::Stake(h) if *h == keys.stake => Some(Signer::Stake),
            _ => None,
        },
        Address::Byron(_) => None,
    };
    Ok(signer.map(|s| (DataFor::Address(address), s)))
}

/// Which key signs data for `address`: `None` when it isn't one of the
/// account's (CIP-30's `AddressNotPK`).
pub fn data_signer(account: &CardanoAccount, request: &DataRequest) -> Result<Option<DataSigner>> {
    Ok(data_key(account, request)?.map(|(target, signer)| {
        let bech32 = target.shown();
        match signer {
            Signer::Payment(p) => DataSigner {
                address: bech32,
                key: "payment".into(),
                role: Some(p.role),
                index: Some(p.index),
            },
            Signer::Stake => DataSigner {
                address: bech32,
                key: "stake".into(),
                role: None,
                index: None,
            },
            Signer::Drep => DataSigner {
                address: bech32,
                key: "drep".into(),
                role: None,
                index: None,
            },
        }
    }))
}

/// CIP-30's `DataSignature`: a COSE_Sign1 and the COSE_Key to check it, hex.
#[derive(Serialize, Debug)]
pub struct DataSignature {
    pub signature: String,
    pub key: String,
}

/// Signs `payload` for `address` as CIP-8 says: a COSE_Sign1 whose
/// protected header names EdDSA and the address, over the payload as given
/// (not hashed).
pub fn sign_data(account: &CardanoAccount, request: &DataRequest) -> Result<DataSignature> {
    let (target, signer) =
        data_key(account, request)?.ok_or_else(|| anyhow!("That address isn't this account's."))?;
    let payload =
        hex::decode(request.payload.trim()).map_err(|_| anyhow!("The data to sign isn't hex."))?;
    let key = match signer {
        Signer::Payment(p) => {
            let role = if p.role == 0 {
                Role::Receive
            } else {
                Role::Change
            };
            account.private_key(role, p.index)?
        }
        Signer::Stake => account.private_key(Role::Staking, request.stake_index)?,
        Signer::Drep => account.private_key(Role::Drep, 0)?,
    }
    .to_ed25519_private_key();

    // { 1 (alg): -8 (EdDSA), "address": bytes }: an address's, or a DRep's key hash.
    let protected = cbor(|e| {
        e.map(2)?
            .u8(1)?
            .i8(-8)?
            .str("address")?
            .bytes(&target.header_bytes())?;
        Ok(())
    });
    let to_sign = cbor(|e| {
        e.array(4)?
            .str("Signature1")?
            .bytes(&protected)?
            .bytes(&[])?
            .bytes(&payload)?;
        Ok(())
    });
    let signature = key.sign(&to_sign);
    let cose_sign1 = cbor(|e| {
        e.array(4)?
            .bytes(&protected)?
            .map(1)?
            .str("hashed")?
            .bool(false)?
            .bytes(&payload)?
            .bytes(signature.as_ref())?;
        Ok(())
    });
    // { 1 (kty): 1 (OKP), 3 (alg): -8 (EdDSA), -1 (crv): 6 (Ed25519), -2 (x): public key }
    let cose_key = cbor(|e| {
        e.map(4)?
            .u8(1)?
            .u8(1)?
            .u8(3)?
            .i8(-8)?
            .i8(-1)?
            .u8(6)?
            .i8(-2)?
            .bytes(key.public_key().as_ref())?;
        Ok(())
    });
    Ok(DataSignature {
        signature: hex::encode(cose_sign1),
        key: hex::encode(cose_key),
    })
}
