// Where the payment comes from: the browser wallets the page can see, and
// the one connected, with what it found there.

import { NETWORKS } from "../../../extension/src/networks";
import type { BrowserWallet } from "../lib/cip30";
import type { Connected } from "../App";
import { usePt } from "../i18n";

export function WalletPanel({
  wallets,
  connected,
  connecting,
  problem,
  onConnect,
  onDisconnect,
}: {
  wallets: BrowserWallet[];
  connected?: Connected;
  /** The wallet being asked, while it's asked. */
  connecting?: string;
  problem?: string;
  onConnect: (wallet: BrowserWallet) => void;
  onDisconnect: () => void;
}) {
  const pt = usePt();
  return (
    <section className="wallet" aria-labelledby="wallet-heading" data-testid="wallet">
      <h2 id="wallet-heading">{pt("pay.wallet.heading")}</h2>
      {connected ? (
        <>
          <div className="wallet__connected">
            {connected.wallet.icon && <img className="wallet__icon" src={connected.wallet.icon} alt="" />}
            <span className="wallet__name" data-testid="wallet-connected">
              {connected.network ? pt("pay.wallet.onNetwork", { name: connected.wallet.name, network: NETWORKS[connected.network].label }) : connected.wallet.name}
            </span>
            <button type="button" className="text-button" onClick={onDisconnect}>
              {pt("pay.wallet.disconnect")}
            </button>
          </div>
          {connected.utxos.leftOut > 0 && <p className="field-note">{pt("pay.wallet.leftOut", { count: connected.utxos.leftOut })}</p>}
          {connected.utxos.unread > 0 && (
            <p className="field-note" data-testid="wallet-unread">
              {pt("pay.wallet.unreadable", { count: connected.utxos.unread })}
            </p>
          )}
          {connected.network && connected.utxos.rows.length === 0 && <p className="field-note field-note--warn">{pt("pay.wallet.empty")}</p>}
        </>
      ) : wallets.length === 0 ? (
        <p className="field-note" data-testid="no-wallet">
          {pt("pay.wallet.none")}
        </p>
      ) : (
        <>
          <div className="wallet__list">
            {wallets.map((w) => (
              <button
                type="button"
                className="wallet__choice"
                key={w.key}
                disabled={connecting !== undefined}
                onClick={() => onConnect(w)}
                data-testid={`connect-${w.key}`}
              >
                {w.icon && <img className="wallet__icon" src={w.icon} alt="" />}
                <span>{connecting === w.name ? pt("pay.wallet.connecting", { name: w.name }) : pt("pay.wallet.connect", { name: w.name })}</span>
              </button>
            ))}
          </div>
          <p className="field-note">{pt("pay.tokens.connectFirst")}</p>
        </>
      )}
      {problem && (
        <p className="field-note field-note--warn" role="alert" data-testid="wallet-problem">
          {problem}
        </p>
      )}
    </section>
  );
}
