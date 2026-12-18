// Pay a Seedelf: the form, the payer's wallet, the review, and the payment
// sent. One job, one transaction.

import { useCallback, useEffect, useMemo, useState } from "react";

import emblem from "../../extension/public/brand/emblem.png";
import { NETWORKS, type NetworkName } from "../../extension/src/networks";
import { ExternalIcon, PlusIcon } from "../../extension/src/ui/components/Icons";
import { explorerUrl } from "../../extension/src/ui/format";
import { Paid } from "./components/Paid";
import { Recipient, type Lookup } from "./components/Recipient";
import { Review } from "./components/Review";
import { WalletPanel } from "./components/WalletPanel";
import { checkRow, holdings, overAda, overAll, unitsOf, type Row } from "./form";
import { usePt } from "./i18n";
import { browserWallets, declined, networkOf, walletWords, type BrowserWallet, type Cip30Api } from "./lib/cip30";
import { protocolParams, seedelfNames, VALID_FOR_SECONDS, type ContractRow } from "./lib/data";
import { registry, withDecimals } from "./lib/decimals";
import { readLink } from "./lib/link";
import { NotLoaded } from "./lib/load";
import { seedelfRow } from "./lib/seedelfs";
import { attachWitnesses, loaded, payment, walletUtxos, type PayResult, type Utxos } from "./lib/wasm";
import { WalletFailed, whyNot } from "./refusal";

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

/** A payment built: what it does, what each Seedelf was asked to be paid, and each token's decimals (form.ts `unitsOf`). */
interface Built {
  result: PayResult;
  asked: string[];
  units: Record<string, number>;
}

type Stage =
  | { kind: "form" }
  | { kind: "building" }
  | ({ kind: "review"; signing?: boolean; problem?: string; maybeSent?: boolean } & Built)
  | ({ kind: "paid" } & Built);

type Contract = { network: NetworkName; rows?: ContractRow[]; down?: boolean };

/** When the page looks again for wallets, which put themselves in `window.cardano` as they load. */
const LOOK_AGAIN_MS = [300, 1000, 2500];

/** The least a read of the names shows it's reading, so a Try again that fails at once is still seen to try. */
const SHOW_READING_MS = 700;

let lastId = 0;
const emptyRow = (): Row => ({ id: ++lastId, name: "", ada: "", tokens: {} });

const NO_UTXOS: Utxos = { rows: [], leftOut: 0, unread: 0 };

export function App() {
  const pt = usePt();
  // The pay link the page was opened with, until a payment is sent and Pay again starts a new one.
  const [link, setLink] = useState(() => readLink(window.location.hash));
  const [rows, setRows] = useState<Row[]>(() => [{ ...emptyRow(), ...(link.to ? { name: link.to } : {}), ...(link.ada ? { ada: link.ada } : {}) }]);
  const [wallets, setWallets] = useState<BrowserWallet[]>(() => browserWallets());
  const [connected, setConnected] = useState<Connected>();
  const [connecting, setConnecting] = useState<string>();
  const [walletProblem, setWalletProblem] = useState<string>();
  const [contract, setContract] = useState<Contract>();
  const [stage, setStage] = useState<Stage>({ kind: "form" });
  const [formProblem, setFormProblem] = useState<string>();
  // Another link was put in this tab since the page loaded (below).
  const [linkChanged, setLinkChanged] = useState(false);
  // A payment the wallet signed and then couldn't confirm it sent: said on its own review, and kept here so the form
  // and any later review still say it once Back leaves that one. A payment sent ends it.
  const [doubt, setDoubt] = useState<{ txHash: string; network: NetworkName }>();

  const preferred: NetworkName = link.network ?? (__MAINNET_ENABLED__ ? "mainnet" : "preprod");
  // The network a link is for: the one it names, or mainnet for a link to a Seedelf that names none, as the wallet
  // writes a mainnet Seedelf's (shared/pay-link.ts), on a page that pays there.
  const linkNetwork: NetworkName | undefined = link.network ?? (link.to && __MAINNET_ENABLED__ ? "mainnet" : undefined);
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

  // A pay link is read as the page loads. Another one put in the same tab changes only what's after the #, which
  // loads nothing: the address bar showed the new link while the form still paid the first one's Seedelf. So the
  // page loads again, and reads it. Pay again's own tidying of the address fires no such event.
  useEffect(() => {
    const changed = () => setLinkChanged(true);
    window.addEventListener("hashchange", changed);
    return () => window.removeEventListener("hashchange", changed);
  }, []);
  // But never from under a payment: one the wallet is signing or sending, one that may have gone out, or one just
  // paid. Loaded again then, the page forgot a payment the wallet went on to send, with nothing left to say it had.
  // It loads again once that screen is left: Back, or Pay again.
  const showsPayment = stage.kind === "paid" || (stage.kind === "review" && (stage.signing === true || stage.maybeSent === true));
  useEffect(() => {
    if (linkChanged && !showsPayment) window.location.reload();
  }, [linkChanged, showsPayment]);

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
  // Said, and never what Review waits on: the wallet is read again only at Review, so held back by what it held at
  // Connect, a wallet topped up since could never be read again.
  const tooMuchAda = connected && usable && connected.utxos.rows.length > 0 ? overAda(checks, connected.utxos.rows) : undefined;
  const found = checks.every((c) => lookup(c.name) === "found");
  const canReview = !!connected && usable && connected.utxos.rows.length > 0 && checks.every((c) => c.ready) && found && together.length === 0;

  const update = (id: number, row: Row) => {
    setFormProblem(undefined);
    setRows((now) => now.map((r) => (r.id === id ? row : r)));
  };

  const connect = async (wallet: BrowserWallet) => {
    setConnecting(wallet.name);
    setWalletProblem(undefined);
    // What the last review said was about the wallet as it was then.
    setFormProblem(undefined);
    try {
      // The page's own two files, whatever the network: its WebAssembly, and the token registry's decimals.
      const [, decimals] = await Promise.all([loaded(), registry()]);
      const api = await wallet.enable();
      const on = networkOf(await api.getNetworkId());
      const usableHere = on !== undefined && (on !== "mainnet" || __MAINNET_ENABLED__);
      const utxos = usableHere ? withDecimals(walletUtxos((await api.getUtxos()) ?? [], on), on, decimals) : NO_UTXOS;
      const change = await api.getChangeAddress();
      setConnected({ wallet, api, ...(on ? { network: on } : {}), utxos, change });
    } catch (e) {
      // A file of the page's that didn't load isn't the wallet's doing: said so, and the next Connect loads it again.
      setWalletProblem(e instanceof NotLoaded ? pt("pay.notLoaded") : pt("pay.wallet.refused", { name: wallet.name, why: walletWords(e) }));
    } finally {
      setConnecting(undefined);
    }
  };

  const review = async () => {
    if (!connected) return;
    setStage({ kind: "building" });
    setFormProblem(undefined);
    const { api, wallet } = connected;
    // A call the wallet rejects, or throws at, in its own words, kept apart from what the builder refuses (refusal.ts).
    const ofWallet = <T,>(call: () => Promise<T>): Promise<T> =>
      Promise.resolve()
        .then(call)
        .catch((e: unknown) => {
          throw new WalletFailed(walletWords(e));
        });
    try {
      const [, decimals] = await Promise.all([loaded(), registry()]);
      // The names and the parameters again, and the wallet's UTxOs and change address, as they are now: a Seedelf
      // moved, or one of the wallet's UTxOs spent since, would fail the payment, and the tip sets how long it stays
      // valid. The change address with the UTxOs: the wallet answers for the account it's on as it's asked, so after
      // a switch there the payment spent the new account and left its change at the one connected first.
      const [names, params, cbors, change] = await Promise.all([
        seedelfNames(network),
        protocolParams(network),
        ofWallet(() => api.getUtxos()),
        ofWallet(() => api.getChangeAddress()),
      ]);
      const utxos = withDecimals(walletUtxos(cbors ?? [], network), network, decimals);
      setConnected({ ...connected, utxos, change });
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
        changeAddress: change,
        invalidHereafter: names.tipSlot + VALID_FOR_SECONDS,
      });
      setStage({ kind: "review", result, asked, units: unitsOf(holdings(utxos.rows)) });
    } catch (e) {
      setStage({ kind: "form" });
      setFormProblem(whyNot(e, wallet.name));
    }
  };

  /** `unsure`: what the review said when an earlier try at sending this same payment was rejected, if one was. */
  const pay = async (built: Built, unsure?: string) => {
    if (!connected) return;
    setStage({ kind: "review", ...built, signing: true, ...(unsure ? { problem: unsure, maybeSent: true } : {}) });
    const name = connected.wallet.name;
    // Signed and put together first: a failure here is before anything could be sent.
    let signed: string;
    try {
      signed = attachWitnesses(built.result.txCbor, await connected.api.signTx(built.result.txCbor, false));
    } catch (e) {
      // Nothing was sent this time. An earlier try's doubt stands: "nothing was sent" would unsay it.
      const problem = unsure ?? (declined(e) ? pt("pay.declined", { name }) : pt("pay.failed", { why: walletWords(e) }));
      setStage({ kind: "review", ...built, problem, ...(unsure ? { maybeSent: true } : {}) });
      return;
    }
    try {
      await connected.api.submitTx(signed);
      setDoubt(undefined);
      setStage({ kind: "paid", ...built });
    } catch (e) {
      // A rejected submit doesn't prove it wasn't sent: a wallet whose server took the transaction and then timed
      // out rejects all the same. Said so, with the id to look up, here and on whatever Back leads to (`doubt`).
      setDoubt({ txHash: built.result.txHash, network });
      setStage({ kind: "review", ...built, problem: pt("pay.warn.maybeSent", { name, why: walletWords(e) }), maybeSent: true });
    }
  };

  /** The line that an earlier payment may have gone out, with where to look it up: on the form, and under a later review. */
  const doubtLine = (earlier: { txHash: string; network: NetworkName }) => (
    <p className="field-note field-note--warn" role="alert" data-testid="maybe-sent-before">
      {pt("pay.warn.maybeSentBefore")}{" "}
      <a className="link" href={explorerUrl(earlier.network, earlier.txHash)} target="_blank" rel="noopener noreferrer">
        {pt("pay.paid.explorer")} <ExternalIcon size={12} />
      </a>
    </p>
  );

  const networkLine = (): string | undefined => {
    if (!connected) return undefined;
    const name = connected.wallet.name;
    if (!walletNetwork) return pt("pay.wallet.otherNetwork", { name });
    if (walletNetwork === "mainnet" && !__MAINNET_ENABLED__) return pt("pay.wallet.mainnetOff", { name });
    if (linkNetwork && linkNetwork !== walletNetwork) {
      return pt("pay.wallet.linkNetwork", { link: NETWORKS[linkNetwork].label, name, network: NETWORKS[walletNetwork].label });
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
            units={stage.units}
            network={network}
            onAgain={() => {
              // Another link came while this one's payment was sent: it's what the address bar says, so it's read.
              if (linkChanged) {
                window.location.reload();
                return;
              }
              setRows([emptyRow()]);
              setStage({ kind: "form" });
              // The link is paid: off the address bar, and no longer what the page reads a network from.
              setLink({});
              window.history.replaceState(null, "", window.location.pathname + window.location.search);
            }}
          />
        ) : stage.kind === "review" && connected ? (
          <>
            {/* Another payment than the one in doubt, whose own review says nothing of it: said first, before Pay. */}
            {doubt && doubt.txHash !== stage.result.txHash && doubtLine(doubt)}
            <Review
              result={stage.result}
              asked={stage.asked}
              units={stage.units}
              network={network}
              walletName={connected.wallet.name}
              signing={!!stage.signing}
              {...(stage.problem ? { problem: stage.problem } : {})}
              {...(stage.maybeSent ? { maybeSent: true } : {})}
              onBack={() => setStage({ kind: "form" })}
              onPay={() => void pay({ result: stage.result, asked: stage.asked, units: stage.units }, stage.maybeSent ? stage.problem : undefined)}
            />
          </>
        ) : (
          <>
            {/* Held still while a payment is built: it's built from the form as it was at the click, so a row
                changed since was ignored by the review that followed, and a Disconnect was undone by it. */}
            <div className="form" inert={stage.kind === "building"}>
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
                    onLookAgain={() => readContract(network)}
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
                  setFormProblem(undefined);
                  setRows((now) => now.map((r) => ({ ...r, tokens: {} })));
                }}
              />

              {together.map((why) => (
                <p className="field-note field-note--warn" key={why}>
                  {why}
                </p>
              ))}
              {tooMuchAda && (
                <p className="field-note field-note--warn" data-testid="ada-over">
                  {tooMuchAda}
                </p>
              )}
            </div>
            {formProblem && (
              <p className="field-note field-note--warn" role="alert" data-testid="form-problem">
                {formProblem}
              </p>
            )}
            {doubt && doubtLine(doubt)}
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
