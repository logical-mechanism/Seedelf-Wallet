//! Warnings before moving handles, paying a script or returning tokens with
//! a removal. The choice belongs to the user, before signing or opening the
//! browser wallet. No handle lookup is needed to recognise a token.

use super::rows::Totals;
use anyhow::{Result, bail};
use colored::Colorize;
use pallas_addresses::{Address, ShelleyPaymentPart};
use seedelf_core::assets::Asset;
use seedelf_core::constants::ADA_HANDLE_POLICY_ID;
use std::collections::BTreeSet;
use std::io::{self, BufRead, Write};

// Match the extension's shared/handles.ts. Only the user token (label 222)
// or a plain name counts. Never print arbitrary token bytes in a terminal.
fn handle(name: &[u8]) -> Option<String> {
    let name = name.strip_prefix(&[0x00, 0x0d, 0xe1, 0x40]).unwrap_or(name);
    if !(1..=28).contains(&name.len())
        || !name
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b"._@-".contains(b))
    {
        return None;
    }
    Some(format!("${}", std::str::from_utf8(name).ok()?))
}

pub(super) struct Handles(BTreeSet<String>);

impl Handles {
    /// Tokens sent to Seedelfs, excluding the payer's change.
    pub(super) fn sent<'a>(assets: impl Iterator<Item = &'a Asset>) -> Self {
        Self(
            assets
                .filter(|a| hex::encode(a.policy_id) == ADA_HANDLE_POLICY_ID)
                .filter_map(|a| handle(&a.token_name))
                .collect(),
        )
    }

    /// The CLI's balance and external sweep use canonical hex from rows::totals.
    pub(super) fn held(totals: &Totals) -> Self {
        Self(
            totals
                .tokens
                .iter()
                .filter(|t| t.policy_id == ADA_HANDLE_POLICY_ID)
                .filter_map(|t| handle(&hex::decode(&t.name).ok()?))
                .collect(),
        )
    }

    pub(super) fn names(&self) -> String {
        self.0
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub(super) fn confirm_deposit(&self) -> Result<()> {
        if self.0.is_empty() {
            return Ok(());
        }
        confirm(&format!(
            "ADA Handles going into Seedelf: {}\nA wallet paying one of these names will pay the Seedelf contract. If it sends no datum, anyone can spend that payment. Keep handles in a public wallet.",
            self.names()
        ))
    }

    pub(super) fn warn_in_balance(&self) {
        if !self.0.is_empty() {
            eprintln!("{}", format!(
                "ADA Handles in your private balance: {}\nAnyone can spend a payment sent to these names without a datum. Move the handles to a public wallet before using them to receive payments.",
                self.names()
            ).bright_yellow());
        }
    }
}

/// A handle can resolve to a script without the payer expecting it. The
/// Seedelf contract itself needs a register however its address was given,
/// with any stake part or none.
fn payment_risk(addr: &Address, wallet_hash: [u8; 28], via_handle: bool) -> Option<&'static str> {
    let Address::Shelley(address) = addr else {
        return None;
    };
    match address.payment() {
        ShelleyPaymentPart::Script(hash) if **hash == wallet_hash => Some(
            "Anyone can spend this payment to the Seedelf contract. To pay someone privately, use their Seedelf name instead.",
        ),
        ShelleyPaymentPart::Script(_) if via_handle => Some(
            "This ADA Handle points to a script. Check that it can accept a payment without a datum.",
        ),
        _ => None,
    }
}

pub(super) fn destination(addr: &Address, wallet_hash: [u8; 28], via_handle: bool) -> Result<()> {
    if !seedelf_core::address::is_script_address(addr) {
        return Ok(());
    }
    println!(
        "{}",
        "That's a script's address. This payment carries no datum: some scripts can never spend it, and some let anyone take it."
            .bright_yellow()
    );
    if let Some(risk) = payment_risk(addr, wallet_hash, via_handle) {
        confirm(&format!("{}\n{risk}", addr.to_bech32()?))?;
    }
    Ok(())
}

/// Remove spends a single deposit. The builder has checked it holds one
/// copy of the burnt token. Show everything else in canonical hex, even
/// when the same name occurs under another policy.
pub(super) fn removal(
    addr: &Address,
    policy: &str,
    name: &[u8],
    mut deposit: Totals,
) -> Result<()> {
    let name = hex::encode(name);
    deposit
        .tokens
        .retain(|t| t.policy_id != policy || t.name != name);
    if deposit.tokens.is_empty() {
        return Ok(());
    }
    let mut warning = format!(
        "Burn Seedelf {name}\nThe remaining ADA and all tokens below will go to\n{}",
        addr.to_bech32()?
    );
    let mut moves_seedelf = false;
    for token in deposit.tokens {
        let kind = if token.policy_id == policy {
            moves_seedelf = true;
            " (Seedelf)"
        } else {
            ""
        };
        warning.push_str(&format!(
            "\n{} {}.{}{kind}",
            token.amount, token.policy_id, token.name
        ));
    }
    if moves_seedelf {
        warning.push_str(
            "\nA Seedelf moved to a public address can no longer receive payments by name.",
        );
    }
    confirm(&warning)
}

fn confirm(warning: &str) -> Result<()> {
    ask(warning, &mut io::stdin().lock(), &mut io::stderr().lock())
}

fn ask(warning: &str, input: &mut impl BufRead, err: &mut impl Write) -> Result<()> {
    writeln!(err, "{}", warning.bright_yellow())?;
    write!(err, "Type yes to continue, or press Enter to cancel: ")?;
    err.flush()?;
    let mut line = String::new();
    input.read_line(&mut line)?;
    if !line.trim().eq_ignore_ascii_case("yes") {
        bail!("Cancelled. Nothing was sent.");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use seedelf_core::assets::Assets;

    #[test]
    fn only_the_payment_credential_matters_for_a_handle_or_direct_payment() {
        use pallas_addresses::{
            Network, PaymentKeyHash, ScriptHash, ShelleyAddress, ShelleyDelegationPart,
        };
        let hash = [3; 28];
        let address = |payment| {
            Address::from(ShelleyAddress::new(
                Network::Mainnet,
                payment,
                ShelleyDelegationPart::Script(ScriptHash::new(hash)),
            ))
        };
        let contract = address(ShelleyPaymentPart::Script(ScriptHash::new(hash)));
        let other_script = address(ShelleyPaymentPart::Script(ScriptHash::new([4; 28])));
        let key = address(ShelleyPaymentPart::Key(PaymentKeyHash::new(hash)));
        for via_handle in [false, true] {
            assert!(
                payment_risk(&contract, hash, via_handle)
                    .unwrap()
                    .contains("Anyone can spend")
            );
            assert_eq!(payment_risk(&key, hash, via_handle), None);
            assert_eq!(
                payment_risk(&other_script, hash, via_handle).is_some(),
                via_handle
            );
        }
    }

    #[test]
    fn recognises_the_same_user_tokens_as_the_wallet_without_printing_untrusted_bytes() {
        let asset =
            |bytes: &[u8]| Asset::new(ADA_HANDLE_POLICY_ID.into(), hex::encode(bytes), 1).unwrap();
        let tokens = [
            asset(b"bob.sub"),
            asset(b"\x00\x0d\xe1\x40alice@home-1"),
            asset(b"\x00\x0d\xe1\x40bob.sub"),
            asset(b"\x00\x06\x43\xb0reference"),
            asset(b"\x00\x0d\xe1\x40"),
            asset(b""),
            asset(b"\x1b[2J"),
            asset(b"\xff"),
            asset(&[b'z'; 29]),
            Asset::new("aa".repeat(28), hex::encode("alice"), 1).unwrap(),
        ];
        assert_eq!(
            Handles::sent(tokens.iter()).names(),
            "$alice@home-1, $bob.sub"
        );
        assert!(Handles::sent(tokens[3..].iter()).confirm_deposit().is_ok());
    }

    #[test]
    fn a_handle_sent_to_a_later_recipient_is_in_the_review() {
        let spec = format!("{}.{}=1", ADA_HANDLE_POLICY_ID, hex::encode("later"));
        let recipients = [Assets::new(), Assets::parse(&spec).unwrap()];
        assert_eq!(
            Handles::sent(recipients.iter().flat_map(|a| &a.items)).names(),
            "$later"
        );
    }

    #[test]
    fn only_a_clear_yes_after_the_warning_continues() {
        for (answer, expected) in [
            ("", false),
            ("\n", false),
            ("no\nyes\n", false),
            ("y\n", false),
            ("yes please\n", false),
            ("yes\n", true),
            (" YES \r\n", true),
        ] {
            let mut output = Vec::new();
            let result = ask("risk", &mut answer.as_bytes(), &mut output);
            assert_eq!(result.is_ok(), expected, "{answer:?}");
            let text = String::from_utf8(output).unwrap();
            assert!(text.find("risk").unwrap() < text.find("Type yes").unwrap());
        }
    }
}
