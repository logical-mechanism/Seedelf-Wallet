use crate::commands::rows;
use crate::setup;
use anyhow::Result;
use blstrs::Scalar;
use colored::Colorize;
use pallas_addresses::Address;
use seedelf_core::address;
use seedelf_core::utxos;
use seedelf_crypto::convert;
use seedelf_display::display;
use seedelf_koios::koios::UtxoResponse;

pub async fn run(network_flag: bool) -> Result<()> {
    display::is_there_an_update().await;
    display::preprod_text(network_flag);
    display::block_number_and_time(network_flag).await;

    println!(
        "{}: {}",
        "\nThe External Wallet".bright_white(),
        "This wallet may receive funds without using the wallet contract.".bright_yellow()
    );

    let scalar: Scalar = setup::unlock_wallet_interactive();

    let vkey: String = convert::secret_key_to_public_key(scalar);
    println!("Public Key Hash: {}", vkey.bright_blue());
    let addr: Address = address::dapp_address(vkey.clone(), network_flag)?;
    let addr_bech32: String = addr
        .to_bech32()
        .map_err(|e| anyhow::anyhow!("Failed to encode address: {e}"))?;
    println!("\nAddress: {}", addr_bech32.bright_blue());
    // What an earlier CLI's address for it, with the shared staking key, still
    // holds is the wallet's too: counted here, and moved by `external sweep`.
    let legacy: String = address::legacy_dapp_address(vkey, network_flag)?
        .to_bech32()
        .map_err(|e| anyhow::anyhow!("Failed to encode address: {e}"))?;

    let all_utxos: Vec<UtxoResponse> =
        utxos::get_addresses_utxos(&[&addr_bech32, &legacy], network_flag).await?;
    let at_legacy = all_utxos.iter().filter(|u| u.address == legacy).count();
    println!(
        "\nWallet Has {} UTxOs",
        all_utxos.len().to_string().bright_yellow()
    );
    if at_legacy > 0 {
        println!(
            "{} {}",
            format!("{at_legacy} of them at its earlier address,").bright_yellow(),
            "staked to a shared key: `external sweep` moves them into your balance."
                .bright_yellow()
        );
    }

    // Anyone can pay this address, so a token's total can pass a u64
    // (chunk 51, r4#1): it's shown in u128, and nothing is built from it.
    let totals = rows::totals(&all_utxos)?;
    println!(
        "\nBalance: {} ₳",
        format!("{:.6}", totals.lovelace as f64 / 1_000_000.0).bright_yellow()
    );
    rows::print_tokens(&totals);

    Ok(())
}
