import { Check, Copy, LogOut, PartyPopper, Play, Power, Share } from "lucide-react";
import { useEffect, useId, useState, type FormEvent } from "react";

import { Artwork } from "@/components/media/artwork";
import { PartyMembers } from "@/components/party/party-members";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { toastManager } from "@/components/ui/toast";
import { t, tn } from "@/lib/i18n";
import {
  codeLength,
  errorCode,
  formatCode,
  inviteText,
  mediaLabel,
  normalizeCode,
  Party,
  partyCodeFrom,
  partyProblem,
  sharedStreamLabel,
  usePartyActions,
  type PartyInfo,
  type Preview,
  type SharedStream,
} from "@/lib/party";
import { cn } from "@/lib/utils";

const fail = (title: string) => (error: unknown) =>
  toastManager.add({ type: "error", title, description: partyProblem(errorCode(error)) });

// The party this device is in: its code to share, who's in it, the host's
// controls, and leaving (or, for the host, ending it for everyone).
export function PartyPanel({
  party,
  canShare,
  playingUrl,
  onPlayShared,
}: {
  party: PartyInfo;
  // Whether the host's stream is one others could open (not a torrent).
  canShare?: boolean;
  // What this device's player is playing now, to mark the host's shared link.
  playingUrl?: string | undefined;
  // Opens the host's shared link in the player (present while in the player).
  onPlayShared?: ((shared: SharedStream) => void) | undefined;
}) {
  const { leave, end } = usePartyActions();
  const [ending, setEnding] = useState(false);
  const shared = !party.isHost ? (party.shared ?? undefined) : undefined;
  const playingShared = shared !== undefined && playingUrl === shared.url;
  return (
    <div className="flex flex-col gap-6">
      <InviteCode code={party.code} />
      <PartyMembers
        members={party.members ?? []}
        maxMembers={party.maxMembers}
        isHost={party.isHost}
      />
      {party.isHost ? (
        <section
          aria-label={t("Host controls")}
          className="flex flex-col gap-1 rounded-2xl bg-foreground/5 p-1"
        >
          <SwitchRow
            label={t("Only I can control playback")}
            description={t("Others can still pause or go back for themselves.")}
            checked={party.hostOnly}
            onChange={(on) =>
              void Party.SetHostOnly(on).catch(fail(t("Couldn’t change who controls playback")))
            }
          />
          <SwitchRow
            label={t("Share my stream")}
            description={
              canShare === false
                ? t("This stream can’t be shared: it plays from this device.")
                : t(
                    "Friends can play your link instead of picking their own. It can carry your debrid key.",
                  )
            }
            checked={party.sharing}
            disabled={canShare === false && !party.sharing}
            onChange={(on) => void Party.SetSharing(on).catch(fail(t("Couldn’t share the stream")))}
          />
        </section>
      ) : (
        <>
          {shared && (
            <div className="flex flex-col gap-2.5 rounded-2xl bg-sun/10 p-3.5">
              <p className="text-small text-foreground">
                {playingShared
                  ? t("Playing {stream}.", { stream: sharedStreamLabel(shared) })
                  : sharingText(shared.sharedBy.trim(), onPlayShared !== undefined)}
              </p>
              {onPlayShared && !playingShared && (
                <Button
                  variant="sun"
                  size="sm"
                  className="w-fit pointer-coarse:min-h-11"
                  onClick={() => onPlayShared(shared)}
                >
                  <Play className="fill-current" />
                  {t("Play {stream}", { stream: sharedStreamLabel(shared) })}
                </Button>
              )}
            </div>
          )}
          {party.hostOnly && (
            <p className="rounded-xl bg-foreground/5 px-3 py-2 text-small text-muted-foreground">
              {t(
                "Only the host can control playback. You can still pause or go back for yourself.",
              )}
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          className="pointer-coarse:min-h-11"
          onClick={() => void leave()}
        >
          <LogOut />
          {t("Leave party")}
        </Button>
        {party.isHost && (
          <Button
            variant="destructive-outline"
            className="pointer-coarse:min-h-11"
            onClick={() => setEnding(true)}
          >
            <Power />
            {t("End for everyone")}
          </Button>
        )}
      </div>
      <p className="text-small text-muted-foreground">
        {t("Watch parties are new in Nuvio and may not always keep perfect time.")}
      </p>
      <AlertDialog open={ending} onOpenChange={setEnding}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("End the watch party?")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("Everyone will be disconnected from it.")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>{t("Cancel")}</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                setEnding(false);
                void end().catch(fail(t("Couldn’t end the watch party")));
              }}
            >
              {t("End party")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

// Who is sharing their stream, and in the player's absence how to play it.
function sharingText(name: string, inPlayer: boolean): string {
  if (inPlayer)
    return name
      ? t("{name} is sharing their stream.", { name })
      : t("The host is sharing their stream.");
  return name
    ? t("{name} is sharing their stream — choose Watch with the party to play it.", { name })
    : t("The host is sharing their stream — choose Watch with the party to play it.");
}

function InviteCode({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    // On a phone the code and its button stack, so neither squeezes (ADR-0063).
    <div className="flex items-center justify-between gap-4 rounded-2xl bg-foreground/5 p-4 ios-compact:flex-col ios-compact:items-stretch">
      <div className="flex flex-col gap-1">
        <p className="type-eyebrow text-muted-foreground">{t("Party code")}</p>
        <p
          aria-label={t("Party code {code}", { code: code.split("").join(" ") })}
          className="font-mono text-[1.75rem] leading-none font-[650] tracking-[0.12em]"
        >
          {formatCode(code)}
        </p>
      </div>
      <div className="flex gap-2 ios-compact:flex-col">
        <Button
          variant="secondary"
          className="pointer-coarse:min-h-11"
          onClick={() =>
            void navigator.clipboard.writeText(inviteText(code)).then(
              () => setCopied(true),
              () => toastManager.add({ type: "error", title: t("Couldn’t copy the invite") }),
            )
          }
        >
          {copied ? <Check /> : <Copy />}
          {copied ? t("Copied") : t("Copy invite")}
        </Button>
        {typeof navigator.share === "function" && (
          <Button
            variant="secondary"
            className="pointer-coarse:min-h-11"
            // Closing the share sheet rejects too: nothing to say.
            onClick={() => void navigator.share({ text: inviteText(code) }).catch(() => {})}
          >
            <Share />
            {t("Share")}
          </Button>
        )}
      </div>
    </div>
  );
}

function SwitchRow({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  const id = useId();
  return (
    <div
      className={cn(
        "flex items-center gap-4 rounded-xl px-3 py-2.5 hover:bg-foreground/4",
        disabled && "opacity-60",
      )}
    >
      <label
        htmlFor={id}
        className={cn(
          "flex min-w-0 flex-1 flex-col",
          disabled ? "cursor-not-allowed" : "cursor-pointer",
        )}
      >
        <span className="text-body font-[590]">{label}</span>
        <span className="text-small text-muted-foreground">{description}</span>
      </label>
      <Switch id={id} checked={checked} disabled={disabled ?? false} onCheckedChange={onChange} />
    </div>
  );
}

// Joining with a friend's code: as six characters are typed, what the code
// joins shows (the title, the host, the seats), and Join joins it.
// initialCode is an invite link's (ADR-0070): filled in, never joined.
export function JoinParty({
  onJoined,
  initialCode = "",
}: {
  onJoined?: () => void;
  initialCode?: string | undefined;
}) {
  const { join } = usePartyActions();
  const [code, setCode] = useState(initialCode);
  const [preview, setPreview] = useState<{ code: string; preview: Preview }>();
  const [joining, setJoining] = useState(false);
  const [problem, setProblem] = useState<string>();
  const clean = normalizeCode(code);
  const complete = clean.length === codeLength;

  useEffect(() => {
    if (!complete) return undefined;
    let live = true;
    Party.Preview(clean).then(
      (answer) => live && setPreview({ code: clean, preview: answer }),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [clean, complete]);
  const shown = complete && preview?.code === clean ? preview.preview : undefined;
  const full = shown !== undefined && shown.maxMembers > 0 && shown.members >= shown.maxMembers;
  const refusal = shown?.error
    ? partyProblem(shown.error)
    : full
      ? partyProblem("party_full")
      : undefined;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!complete || joining) return;
    setJoining(true);
    setProblem(undefined);
    join(clean).then(
      () => onJoined?.(),
      (error: unknown) => {
        setJoining(false);
        setProblem(partyProblem(errorCode(error)));
      },
    );
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <label className="flex flex-col gap-2">
        <span className="text-body text-muted-foreground">
          {t("Enter the 6-character code your friend shared.")}
        </span>
        <input
          aria-label={t("Party code")}
          value={formatCode(code)}
          onChange={(event) => {
            setProblem(undefined);
            const typed = event.target.value;
            const letters = normalizeCode(typed);
            // More than a code at once is a dropped or autofilled message.
            const found = letters.length > codeLength ? partyCodeFrom(typed) : undefined;
            setCode(found ?? letters.slice(0, codeLength));
          }}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            const found = partyCodeFrom(text);
            // A message with no code in it would only fill the field with its
            // first six letters; part of a code pastes as usual.
            if (!found && normalizeCode(text).length <= codeLength) return;
            event.preventDefault();
            if (!found) return;
            setProblem(undefined);
            setCode(found);
          }}
          onKeyDown={(event) => event.stopPropagation()}
          onKeyUp={(event) => event.stopPropagation()}
          autoComplete="off"
          spellCheck={false}
          placeholder="ABC DEF"
          // A field's own width is its 20-character default, which on a phone
          // is wider than the screen: fill the column, and let it shrink.
          className="h-14 w-full min-w-0 rounded-2xl bg-foreground/6 px-5 text-center font-mono text-[1.625rem] font-[650] tracking-[0.18em] uppercase outline-none placeholder:text-muted-foreground/50 focus-visible:ring-2 focus-visible:ring-ring"
        />
      </label>
      {complete && !shown && (
        <p className="flex items-center gap-2 text-small text-muted-foreground">
          <Spinner className="size-3.5" />
          {t("Looking for the party…")}
        </p>
      )}
      {shown?.media && !refusal && (
        <div className="flex items-center gap-3 rounded-2xl bg-foreground/5 p-3">
          {shown.media.poster ? (
            <Artwork
              src={shown.media.poster}
              use="poster"
              title={shown.media.title}
              className="aspect-[2/3] w-12 shrink-0 rounded-lg"
            />
          ) : (
            <span className="grid aspect-[2/3] w-12 shrink-0 place-items-center rounded-lg bg-foreground/8">
              <PartyPopper aria-hidden className="size-5 text-muted-foreground" />
            </span>
          )}
          <div className="flex min-w-0 flex-col gap-0.5">
            <p className="truncate text-body font-[590]">{mediaLabel(shown.media)}</p>
            <p className="truncate text-small text-muted-foreground">
              {shown.host ? `${t("Hosted by {host}", { host: shown.host })} · ` : ""}
              <span className="tnum">
                {tn(shown.maxMembers, "{members} of {count} seat", "{members} of {count} seats", {
                  members: shown.members,
                })}
              </span>
            </p>
          </div>
        </div>
      )}
      {(problem ?? refusal) && (
        <p role="alert" className="text-small text-destructive-foreground">
          {problem ?? refusal}
        </p>
      )}
      <Button
        type="submit"
        size="lg"
        className="pointer-coarse:min-h-11"
        disabled={!complete || joining || refusal !== undefined}
      >
        {joining && <Spinner />}
        {t("Join")}
      </Button>
    </form>
  );
}
