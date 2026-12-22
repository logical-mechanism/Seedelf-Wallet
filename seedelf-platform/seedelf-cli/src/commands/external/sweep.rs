use crate::commands::{review::Handles, rows, submit};
use crate::setup;
use anyhow::Result;
use blstrs::Scalar;
use colored::Colorize;
use pallas_addresses::Address;
use pallas_txbuilder::BuiltTransaction;
use seedelf_core::assets::Assets;
use seedelf_core::constants::{Config, get_config};
use seedelf_core::{address, build, utxos};
use seedelf_crypto::convert;
use seedelf_crypto::register::Register;
use seedelf_display::display;
use seedelf_koios::koios::{ProtocolParameters, UtxoResponse, epoch_params};

pub async fn run(network_flag: bool, variant: u64) -> Result<()> {
    display::is_there_an_update().await;
    display::preprod_text(network_flag);
    println!("\n{}", "Sweeping the External Wallet".bright_blue());

    let config: Config = get_config(variant, network_flag)?;
    let params = epoch_params(network_flag).await?;

    let wallet_addr: Address =
        address::wallet_contract(network_flag, config.contract.wallet_contract_hash);

    let scalar: Scalar = setup::unlock_wallet_interactive();

    let vkey: String = convert::secret_key_to_public_key(scalar);
    let addr: Address = address::dapp_address(vkey.clone(), network_flag)?;
    let addr_bech32: String = addr
        .to_bech32()
        .map_err(|e| anyhow::anyhow!("Failed to encode address: {e}"))?;
    // And its earlier address, with the shared staking key: the same key spends
    // both, so what's left there comes in with the rest.
    let legacy: String = address::legacy_dapp_address(vkey.clone(), network_flag)?
        .to_bech32()
        .map_err(|e| anyhow::anyhow!("Failed to encode address: {e}"))?;

    let all_utxos: Vec<UtxoResponse> =
        utxos::get_addresses_utxos(&[&addr_bech32, &legacy], network_flag).await?;
    let signer = pallas_crypto::hash::Hash::new(
        hex::decode(&vkey)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("The dApp key hash must be 28 bytes"))?,
    );
    let owner: Register = Register::create(scalar)?;

    let (tx, tx_fee, totals) = prepare(&params, all_utxos, &owner, &wallet_addr, signer)?;
    rows::print_tokens(&totals);
    println!(
        "{} {}",
        "\nTx Fee:".bright_blue(),
        tx_fee.to_string().bright_white()
    );

    Handles::held(&totals).confirm_deposit()?;
    let signed_tx_cbor: BuiltTransaction =
        tx.sign(convert::secret_key_to_private_key(scalar)).unwrap();

    println!(
        "\nTx Cbor: {}",
        hex::encode(signed_tx_cbor.tx_bytes.clone()).white()
    );

    submit::submit(signed_tx_cbor.tx_bytes.as_ref(), network_flag).await
}

/// Every token in the selected inputs goes into the contract. Keep the totals
/// with the successful draft so rows tried and left behind never reach review.
fn prepare(
    params: &ProtocolParameters,
    all_utxos: Vec<UtxoResponse>,
    owner: &Register,
    wallet_addr: &Address,
    signer: pallas_crypto::hash::Hash<28>,
) -> Result<(BuiltTransaction, u64, rows::Totals)> {
    let deposit = |tokens: &Assets| build::minimum_deposit(params, tokens);
    let mut stayed = Vec::new();
    let rows = rows::sweepable(
        rows::by_worth(all_utxos, &deposit)?,
        0,
        usize::MAX,
        &mut stayed,
    )?;
    let swept = rows::most_that_fit(rows, &deposit, &mut stayed, |rows| {
        let (tx, fee) = build::external_sweep(params, rows, owner, wallet_addr, signer)?;
        Ok((tx, fee, rows::totals(rows)?))
    });
    rows::print_stayed(&stayed, swept.is_ok().then_some("external sweep"));
    swept
}

#[cfg(test)]
mod tests {
    use super::*;
    use pallas_traverse::MultiEraTx;
    use seedelf_core::constants::ADA_HANDLE_POLICY_ID;
    use seedelf_koios::koios::Asset;

    #[test]
    fn reviewed_handles_match_the_unsigned_sweep_even_when_it_leaves_a_row() {
        let recorded: serde_json::Value = serde_json::from_str(include_str!(
            "../../../tests/cli/fixtures/epoch_params.json"
        ))
        .unwrap();
        let params = ProtocolParameters::from_koios(&recorded[0]).unwrap();
        let wallet = address::wallet_contract(
            true,
            get_config(1, true).unwrap().contract.wallet_contract_hash,
        );
        let owner = Register::create(Scalar::from(7u64)).unwrap();
        let row = |n: u8, name: &[u8]| UtxoResponse {
            tx_hash: hex::encode([n; 32]),
            value: "8000000".into(),
            asset_list: Some(vec![Asset {
                policy_id: ADA_HANDLE_POLICY_ID.to_uppercase(),
                asset_name: hex::encode_upper(name),
                quantity: "1".into(),
                ..Default::default()
            }]),
            ..Default::default()
        };
        let mut later = row(3, b"left");
        later.reference_script = Some(Default::default()); // no size or bytes
        let rows = vec![row(1, b"alice"), row(2, b"\x00\x0d\xe1\x40bob"), later];
        let (tx, fee, totals) = prepare(
            &params,
            rows,
            &owner,
            &wallet,
            pallas_crypto::hash::Hash::new([7; 28]),
        )
        .unwrap();
        assert_eq!(Handles::held(&totals).names(), "$alice, $bob");
        let decoded = MultiEraTx::decode(tx.tx_bytes.as_ref()).unwrap();
        assert_eq!(decoded.inputs().len(), 2);
        assert!(decoded.vkey_witnesses().is_empty());
        assert_eq!(decoded.fee(), Some(fee));
        let mut actual = std::collections::BTreeMap::new();
        let mut paid = 0;
        for output in decoded.outputs() {
            assert_eq!(output.address().unwrap(), wallet);
            assert!(output.datum().is_some());
            paid += output.value().coin();
            for policy in output.value().assets() {
                for token in policy.assets() {
                    actual.insert(
                        (hex::encode(policy.policy()), hex::encode(token.name())),
                        u128::from(token.output_coin().unwrap()),
                    );
                }
            }
        }
        assert_eq!(paid + fee, 16_000_000);
        assert_eq!(
            actual,
            totals
                .tokens
                .into_iter()
                .map(|t| ((t.policy_id, t.name), t.amount))
                .collect()
        );
    }
}
