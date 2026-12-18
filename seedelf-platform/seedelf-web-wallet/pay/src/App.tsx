// Pay a Seedelf: the form, the payer's wallet, the review, and the payment
// sent. One job, one transaction.

import { useCallback, useEffect, useMemo, useState } from "react";

import emblem from "../../extension/public/brand/emblem.png";
import { NETWORKS, type NetworkName } from "../../extension/src/networks";
import { PlusIcon } from "../../extension/src/ui/components/Icons";
import { Paid } from "./components/Paid";
import { Recipient, type Lookup } from "./components/Recipient";
import { Review } from "./components/Review";
import { WalletPanel } from "./components/WalletPanel";
import { checkRow, holdings, overAll, type Row } from "./form";
import { usePt } from "./i18n";
import { browserWallets, declined, networkOf, walletWords, type BrowserWallet, type Cip30Api } from "./lib/cip30";
import { protocolParams, seedelfNames, ServerDown, VALID_FOR_SECONDS, type ContractRow } from "./lib/data";
import { readLink } from "./lib/link";
import { seedelfRow } from "./lib/seedelfs";
import { attachWitnesses, loaded, payment, walletUtxos, type PayResult, type Utxos } from "./lib/wasm";

const SOURCE = "https://github.com/logical-mechanism/Seedelf-Wallet";
// The policy's section for this page (call 4), where it says what the page and those it reads learn.
const PRIVACY = `${SOURCE}/blob/main/seedelf-platform/seedelf-web-wallet/docs/store/privacy-policy.md#the-pay-page`;

/** The payer's wallet, enabled, and what the page read from it. */
export interface Connected {
  wallet: BrowserWallet;
  api: Cip30Api;
  /** Undefined on a network the page doesn't know. */
  network?: NetworkName;
  utxos: Utxos;
  /** CIP-30's `getChangeAddress`: its bytes in hex. */
  change: string;
}

type Stage =
  | { kind: "form" }
  | { kind: "building" }
  | { kind: "review"; result: PayResult; asked: string[]; signing?: boolean; problem?: string }
  | { kind: "paid"; result: PayResult; asked: string[] };

type Contract = { network: NetworkName; rows?: ContractRow[]; down?: boolean };

/** When the page looks again for wallets, which put themselves in `window.cardano` as they load. */
const LOOK_AGAIN_MS = [300, 1000, 2500];

/** The least a read of the names shows it's reading, so a Try again that fails at once is still seen to try. */
const SHOW_READING_MS = 700;

let lastId = 0;
const emptyRow = (): Row => ({ id: ++lastId, name: "", ada: "", tokens: {} });

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function App() {
  const pt = usePt();
  const link = useMemo(() => readLink(window.location.hash), []);
  const [rows, setRows] = useState<Row[]>(() => [{ ...emptyRow(), ...(link.to ? { name: link.to } : {}), ...(link.ada ? { ada: link.ada } : {}) }]);
  const [wallets, setWallets] = useState<BrowserWallet[]>(() => browserWallets());
  const [connected, setConnected] = useState<Connected>();
  const [connecting, setConnecting] = useState<string>();
  const [walletProblem, setWalletProblem] = useState<string>();
  const [contract, setContract] = useState<Contract>();
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [formProblem, setFormProblem] = useState<string>();

  const preferred: NetworkName = link.network ?? (__MAINNET_ENABLED__ ? "mainnet" : "preprod");
  const walletNetwork = connected?.network;
  const usable = !connected || (walletNetwork !== undefined && (walletNetwork !== "mainnet" || __MAINNET_ENABLED__));
  const network: NetworkName = walletNetwork && usable ? walletNetwork : preferred;

  // Wallets put themselves in `window.cardano` as they load: look again a few times, and when the page is back in view.
  useEffect(() => {
    const look = () => setWallets(browserWallets());
    const timers = LOOK_AGAIN_MS.map((ms) => window.setTimeout(look, ms));
    window.addEventListener("focus", look);
    return () => {
      timers.forEach((t) => window.clearTimeout(t));
      window.removeEventListener("focus", look);
    };
  }, []);

  const held = useMemo(() => (connected ? holdings(connected.utxos.rows) : []), [connected]);
  const checks = rows.map((row) => checkRow(row, network, held));
  const wantsContract = checks.some((c) => c.name);

  const readContract = useCallback((on: NetworkName) => {
    setContract({ network: on });
    const started = Date.now();
    const settle = (next: Contract) => {
      const show = () => setContract((now) => (now?.network === on && !now.rows && !now.down ? next : now));
      window.setTimeout(show, Math.max(0, SHOW_READING_MS - (Date.now() - started)));
    };
    seedelfNames(on).then(
      ({ rows }) => settle({ network: on, rows }),
      () => settle({ network: on, down: true }),
    );
  }, []);

  // The contract is read once a whole name is typed, and again on another network.
  useEffect(() => {
    if (wantsContract && contract?.network !== network) readContract(network);
  }, [wantsContract, network, contract?.network, readContract]);

  const lookup = (name: string | undefined): Lookup | undefined => {
    if (!name || contract?.network !== network) return undefined;
    if (contract.down) return "unread";
    if (!contract.rows) return "reading";
    return seedelfRow(contract.rows, name) ? "found" : "missing";
  };

  const together = overAll(checks, held, network);
  const found = checks.every((c) => lookup(c.name) === "found");
  const canReview = !!connected && usable && connected.utxos.rows.length > 0 && checks.every((c) => c.ready) && found && together.length === 0;

  const update = (id: number, row: Row) => {
    setFormProblem(undefined);
    setRows((now) => now.map((r) => (r.id === id ? row : r)));
  };

  const connect = async (wallet: BrowserWallet) => {
    setConnecting(wallet.name);
    setWalletProblem(undefined);
    try {
      await loaded();
      const api = await wallet.enable();
      const on = networkOf(await api.getNetworkId());
      const usableHere = on !== undefined && (on !== "mainnet" || __MAINNET_ENABLED__);
      const utxos = usableHere ? walletUtxos((await api.getUtxos()) ?? [], on) : { rows: [], leftOut: 0 };
      const change = await api.getChangeAddress();
      setConnected({ wallet, api, ...(on ? { network: on } : {}), utxos, change });
    } catch (e) {
      setWalletProblem(pt("pay.wallet.refused", { name: wallet.name, why: walletWords(e) }));
    } finally {
      setConnecting(undefined);
    }
  };

  const review = async () => {
    if (!connected) return;
    setStage({ kind: "building" });
    setFormProblem(undefined);
    try {
      await loaded();
      // The names, the wallet's UTxOs and the parameters again, as they are now: a Seedelf moved, or one of the
      // wallet's UTxOs spent since, would fail the payment, and the tip sets how long it stays valid.
      const [names, params, cbors] = await Promise.all([seedelfNames(network), protocolParams(network), connected.api.getUtxos()]);
      const utxos = walletUtxos(cbors ?? [], network);
      setConnected({ ...connected, utxos });
      setContract({ network, rows: names.rows });
      const recipients = checks.map((c) => seedelfRow(names.rows, c.name!));
      // One no longer on the network: back to the form, which says which.
      if (recipients.some((r) => !r)) {
        setStage({ kind: "form" });
        return;
      }
      const asked = checks.map((c) => c.lovelace ?? "0");
      const result = payment({
        network,
        params,
        utxos: utxos.rows,
        payments: checks.map((c, i) => ({
          to: c.name!,
          recipient: recipients[i]!,
          lovelace: asked[i]!,
          tokens: c.tokens.map((t) => ({ policyId: t.policyId, assetName: t.assetName, quantity: t.quantity })),
        })),
        changeAddress: connected.change,
        invalidHereafter: names.tipSlot + VALID_FOR_SECONDS,
      });
      setStage({ kind: "review", result, asked });
    } catch (e) {
      setStage({ kind: "form" });
      setFormProblem(e instanceof ServerDown ? pt("pay.serverDown") : messageOf(e));
    }
  };

  const pay = async (result: PayResult, asked: string[]) => {
    if (!connected) return;
    setStage({ kind: "review", result, asked, signing: true });
    const name = connected.wallet.name;
    let witnesses: string;
    try {
      witnesses = await connected.api.signTx(result.txCbor, false);
    } catch (e) {
      setStage({ kind: "review", result, asked, problem: declined(e) ? pt("pay.declined", { name }) : pt("pay.failed", { why: walletWords(e) }) });
      return;
    }
    try {
      await connected.api.submitTx(attachWitnesses(result.txCbor, witnesses));
      setStage({ kind: "paid", result, asked });
    } catch (e) {
      setStage({ kind: "review", result, asked, problem: pt("pay.failed", { why: walletWords(e) }) });
    }
  };

  const networkLine = (): string | undefined => {
    if (!connected) return undefined;
    const name = connected.wallet.name;
    if (!walletNetwork) return pt("pay.wallet.otherNetwork", { name });
    if (walletNetwork === "mainnet" && !__MAINNET_ENABLED__) return pt("pay.wallet.mainnetOff", { name });
    if (link.network && link.network !== walletNetwork) {
      return pt("pay.wallet.linkNetwork", { link: NETWORKS[link.network].label, name, network: NETWORKS[walletNetwork].label });
    }
    return undefined;
  };

  return (
    <div className="page">
      <header className="header">
        <img className="header__emblem" src={emblem} alt="" width={48} height={48} />
        <div>
          <h1>{pt("pay.title")}</h1>
          <p className="header__intro">{pt("pay.intro")}</p>
        </div>
        <span className="badge" data-testid="network">
          {NETWORKS[network].label}
        </span>
      </header>
      {!__MAINNET_ENABLED__ && <p className="field-note">{pt("pay.preprodOnly")}</p>}

      <main>
        {stage.kind === "paid" ? (
          <Paid
            result={stage.result}
            asked={stage.asked}
            network={network}
            onAgain={() => {
              setRows([emptyRow()]);
              setStage({ kind: "form" });
              window.history.replaceState(null, "", window.location.pathname + window.location.search);
            }}
          />
        ) : stage.kind === "review" && connected ? (
          <Review
            result={stage.result}
            asked={stage.asked}
            network={network}
            walletName={connected.wallet.name}
            signing={!!stage.signing}
            {...(stage.problem ? { problem: stage.problem } : {})}
            onBack={() => setStage({ kind: "form" })}
            onPay={() => void pay(stage.result, stage.asked)}
          />
        ) : (
          <>
            {rows.map((row, i) => {
              const check = checks[i]!;
              const found = lookup(check.name);
              return (
                <Recipient
                  key={row.id}
                  row={row}
                  check={check}
                  index={i}
                  removable={rows.length > 1}
                  network={network}
                  {...(found ? { lookup: found } : {})}
                  {...(connected ? { held } : {})}
                  onChange={(next) => update(row.id, next)}
                  onRemove={() => setRows((now) => now.filter((r) => r.id !== row.id))}
                />
              );
            })}
            <button type="button" className="text-button add" onClick={() => setRows((now) => [...now, emptyRow()])} data-testid="add-recipient">
              <PlusIcon size={14} /> {pt("pay.recipient.add")}
            </button>
            {contract?.network === network && contract.down && (
              <p className="field-note field-note--warn" role="alert">
                {pt("pay.serverDown")}{" "}
                <button type="button" className="text-button" onClick={() => readContract(network)}>
                  {pt("pay.tryAgain")}
                </button>
              </p>
            )}

            <WalletPanel
              wallets={wallets}
              {...(connected ? { connected } : {})}
              {...(connecting ? { connecting } : {})}
              {...(walletProblem ? { problem: walletProblem } : networkLine() ? { problem: networkLine()! } : {})}
              onConnect={(w) => void connect(w)}
              onDisconnect={() => {
                setConnected(undefined);
                setRows((now) => now.map((r) => ({ ...r, tokens: {} })));
              }}
            />

            {together.map((why) => (
              <p className="field-note field-note--warn" key={why}>
                {why}
              </p>
            ))}
            {formProblem && (
              <p className="field-note field-note--warn" role="alert" data-testid="form-problem">
                {formProblem}
              </p>
            )}
            <div className="actions">
              <button type="button" className="button" disabled={!canReview || stage.kind === "building"} onClick={() => void review()} data-testid="review-button">
                {stage.kind === "building" ? pt("pay.review.building") : pt("pay.review.button")}
              </button>
            </div>
          </>
        )}
      </main>

      <footer className="footer">
        <a className="link" href={SOURCE} target="_blank" rel="noopener noreferrer">
          {pt("pay.footer.source")}
        </a>
        <a className="link" href={PRIVACY} target="_blank" rel="noopener noreferrer">
          {pt("pay.footer.privacy")}
        </a>
        <span>{pt("pay.footer.built", { commit: __COMMIT__ })}</span>
      </footer>
    </div>
  );
}
