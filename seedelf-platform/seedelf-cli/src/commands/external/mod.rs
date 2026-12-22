use clap::{Args, Subcommand};

pub mod balance;
pub mod sweep;

#[derive(Subcommand)]
pub(crate) enum ExternalCommands {
    /// View external wallet balances
    Balance,
    /// Sweep what fits into the wallet. Review any ADA Handles before signing.
    Sweep,
}

#[derive(Args)]
pub(crate) struct ExternalArgs {
    #[command(subcommand)]
    pub(crate) command: ExternalCommands,
}

pub(crate) async fn run(args: ExternalArgs, preprod_flag: bool, variant: u64) {
    match args.command {
        ExternalCommands::Balance => {
            if let Err(err) = balance::run(preprod_flag).await {
                eprintln!("Error: {err:#}");
            }
        }
        ExternalCommands::Sweep => {
            if let Err(err) = sweep::run(preprod_flag, variant).await {
                eprintln!("Error: {err:#}");
            }
        }
    }
}
