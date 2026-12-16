//! The pay page's payment (chunk 60): Seedelfs paid from a browser wallet's
//! UTxOs (CIP-30), built as [`account_send`] builds the public account's
//! payment to a Seedelf, and left unsigned for that wallet to sign.
//!
//! Every Seedelf goes through Send's own checks: its whole name, the contract
//! UTxO holding it at the contract's own address ([`recipient_register`]),
//! its register payable (`build::account_send_many`'s `is_payable`), and each
//! amount raised to the least its output needs ([`account_amount`]).

use super::*;

/// A payment from a browser wallet to Seedelfs, as JSON from the pay page.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PayRequest {
    pub network: String,
    /// One row of Koios's `epoch_params`.
    pub params: serde_json::Value,
    /// The payer's UTxOs, as `cip30::utxo_row` reads the wallet's `getUtxos`.
    pub utxos: Vec<UtxoResponse>,
    /// Who's paid, in order, one to [`MAX_RECIPIENTS`]: each a Seedelf's
    /// whole name with the contract UTxO holding it, and an amount.
    pub payments: Vec<SendPayment>,
    /// Where the change goes: the wallet's `getChangeAddress`, the address's
    /// bytes in hex as CIP-30 gives them, or its bech32.
    pub change_address: String,
    /// As for a move-in: see [`MoveInRequest::invalid_hereafter`].
    #[serde(default)]
    pub invalid_hereafter: Option<u64>,
}

/// An unsigned payment to Seedelfs, and what it does.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PayResult {
    /// Unsigned: the payer's wallet signs it (CIP-30's `signTx`).
    pub tx_cbor: String,
    pub tx_hash: String,
    /// Each Seedelf and what it's paid, in the order asked.
    pub payments: Vec<Paid>,
    pub fee: String,
    /// How many of the wallet's UTxOs it spends.
    pub inputs: usize,
}

/// Builds a payment from a browser wallet's UTxOs to each of
/// `request.payments`, every one a Seedelf, each under a fresh
/// re-randomization of its register (`build::account_send_many`), its change
/// to the wallet's own change address. No withdrawal and no note. The fee is
/// priced for one signature from each payment key among the UTxOs it spends.
pub fn pay_seedelfs(request: PayRequest) -> Result<PayResult> {
    let chain = chain_of(&request.network, &request.params)?;
    check_recipients(request.payments.len())?;
    let sends: Vec<SendTo> = request
        .payments
        .iter()
        .map(|p| {
            if !is_seedelf_name(p.to.trim()) {
                bail!("A Seedelf's name is 64 hex characters starting 5eed0e1f");
            }
            if p.lovelace.is_none() {
                bail!("Each Seedelf needs an amount");
            }
            SendTo::read(&chain, p)
        })
        .collect::<Result<_>>()?;
    let mut pays = Vec::with_capacity(sends.len());
    let mut minimums = Vec::with_capacity(sends.len());
    for (send, p) in sends.iter().zip(&request.payments) {
        let (amount, minimum) =
            account_amount(&chain.params, send.payee(), &p.lovelace, &p.tokens)?;
        pays.push(AccountPay::new(
            send.payee(),
            amount,
            &picked_of(&p.tokens)?,
        ));
        minimums.push(minimum);
    }
    let change = change_address(chain.network_flag, &request.change_address)?;

    let built = build::account_send_many(
        &chain.params,
        &request.utxos,
        &pays,
        chain.network_flag,
        &change,
        &Staking::none(),
        None,
        request.invalid_hereafter,
    )?;

    let payments = request
        .payments
        .iter()
        .zip(&built.paid)
        .zip(minimums)
        .map(|((p, lovelace), minimum)| Paid {
            to: p.to.trim().to_string(),
            lovelace: lovelace.to_string(),
            minimum: minimum.map(|m| m.to_string()),
            tokens: p.tokens.clone(),
        })
        .collect();
    Ok(PayResult {
        tx_cbor: hex::encode(&built.tx.tx_bytes.0),
        tx_hash: hex::encode(built.tx.tx_hash.0),
        payments,
        fee: built.fee.to_string(),
        inputs: built.inputs.len(),
    })
}

/// The wallet's change address: an address on this network ([`payable_address`])
/// whose payment part is a key, as a wallet's own is. A script's would leave
/// the change for that script's rules to release. CIP-30 gives its bytes in
/// hex; a bech32 address is never hex (`addr` holds an `r`).
fn change_address(network_flag: bool, given: &str) -> Result<Address> {
    let given = given.trim();
    let bech32 = match hex::decode(given)
        .ok()
        .and_then(|bytes| Address::from_bytes(&bytes).ok())
    {
        Some(address) => address
            .to_bech32()
            .map_err(|_| anyhow!("The wallet's change address isn't a key's address"))?,
        None => given.to_string(),
    };
    let address = payable_address(network_flag, &bech32)?;
    match &address {
        Address::Shelley(s) if matches!(s.payment(), ShelleyPaymentPart::Key(_)) => Ok(address),
        _ => bail!("The wallet's change address isn't a key's address"),
    }
}
