import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { CancellablePromise } from "@wailsio/runtime";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vite-plus/test";

import { Service as Backup, type Summary } from "@bindings/backup";
import { BackupRows } from "@/components/settings/backup-rows";
import { toastManager } from "@/components/ui/toast";
import { profilesQuery } from "@/lib/account";
import { backupProblem } from "@/lib/backup";
import { accountQuery, currentProfileQuery } from "@/lib/profile";
import { onCompactIOS } from "@/test/ios";

// Settings › Account › Backup (ADR-0072).

const summary: Summary = {
  token: "opened-1",
  profile: "Living room",
  savedAt: Date.UTC(2026, 11, 20, 12),
  library: 12,
  progress: 1,
  watched: 40,
  addons: 2,
};

interface Who {
  guest?: boolean;
  kids?: boolean;
  hasGuest?: boolean;
}

function renderRows({ guest = true, kids = false, hasGuest = guest }: Who = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  client.setQueryData([...currentProfileQuery.queryKey], { id: 7, name: "Sam", guest, kids });
  client.setQueryData([...accountQuery.queryKey], { signedIn: !guest, sessionEnded: false });
  client.setQueryData([...profilesQuery.queryKey], hasGuest ? [{ id: 1, guest: true }] : []);
  render(
    <QueryClientProvider client={client}>
      <BackupRows profileId={7} />
    </QueryClientProvider>,
  );
  return client;
}

let add: MockInstance<typeof toastManager.add>;

const failing = (code: string) =>
  CancellablePromise.reject(new Error("backup", { cause: { code } }));

beforeEach(() => {
  add = vi.spyOn(toastManager, "add");
  vi.mocked(Backup.Save).mockClear();
  vi.mocked(Backup.Restore).mockClear();
  vi.mocked(Backup.Save).mockImplementation(() => CancellablePromise.resolve(true));
  vi.mocked(Backup.Open).mockImplementation(() => CancellablePromise.resolve(summary));
  vi.mocked(Backup.Restore).mockImplementation(() =>
    CancellablePromise.resolve({ library: 3, progress: 1, watched: 0, addons: 0 }),
  );
});

async function save(user: UserEvent, withAddons: boolean) {
  await user.click(screen.getByRole("button", { name: "Save a backup" }));
  const dialog = await screen.findByRole("alertdialog");
  if (withAddons) await user.click(within(dialog).getByRole("switch", { name: "Include addons" }));
  await user.click(within(dialog).getByRole("button", { name: "Save" }));
}

describe("saving a backup", () => {
  it.each([false, true])("passes Include addons = %s to Go", async (withAddons) => {
    const user = userEvent.setup();
    renderRows();
    await save(user, withAddons);
    expect(Backup.Save).toHaveBeenCalledWith(7, { addons: withAddons });
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(expect.objectContaining({ title: "Backup saved" })),
    );
  });

  it("says nothing when the file dialog is cancelled", async () => {
    vi.mocked(Backup.Save).mockImplementation(() => CancellablePromise.resolve(false));
    const user = userEvent.setup();
    renderRows();
    await save(user, false);
    await waitFor(() => expect(Backup.Save).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(add).not.toHaveBeenCalled();
  });
});

describe("restoring a backup", () => {
  it.each([
    [true, /choose Switch profile, then Guest/],
    [false, /sign out and continue as a guest/],
  ])("is off for a synced profile and says how to use Guest (%s)", (hasGuest, reason) => {
    renderRows({ guest: false, hasGuest });
    const button = screen.getByRole("button", { name: "Restore a backup" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(reason);
  });

  it("shows what's in the file, then restores it and refetches the profile", async () => {
    const user = userEvent.setup();
    const client = renderRows();
    const mine = [
      ["library", 7],
      ["progress", 7, "tt1"],
      ["settings", "profile", 7],
    ];
    const others = [
      ["library", 8],
      ["settings", "device"],
    ];
    for (const key of [...mine, ...others]) client.setQueryData(key, []);

    await user.click(screen.getByRole("button", { name: "Restore a backup" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Living room’s backup from");
    expect(dialog).toHaveTextContent("2026");
    expect(dialog).toHaveTextContent(
      "12 library titles, 1 progress entry, 40 watched marks, and 2 addons",
    );
    expect(dialog).toHaveTextContent("Settings are replaced; library and progress are merged.");
    expect(Backup.Restore).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Restore" }));
    expect(Backup.Restore).toHaveBeenCalledWith(7, "opened-1");
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Backup restored",
          description: expect.stringContaining("3 library titles, 1 progress entry"),
        }),
      ),
    );
    for (const key of mine) expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    for (const key of others) expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it("asks nothing when no file is chosen", async () => {
    vi.mocked(Backup.Open).mockImplementation(() => CancellablePromise.resolve(null));
    const user = userEvent.setup();
    renderRows();
    await user.click(screen.getByRole("button", { name: "Restore a backup" }));
    await waitFor(() => expect(Backup.Open).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(add).not.toHaveBeenCalled();
  });

  it("words a file that can't be read", async () => {
    vi.mocked(Backup.Open).mockImplementation(() => failing("newer"));
    const user = userEvent.setup();
    renderRows();
    await user.click(screen.getByRole("button", { name: "Restore a backup" }));
    await waitFor(() =>
      expect(add).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          description: expect.stringMatching(/newer Peli/),
        }),
      ),
    );
  });

  it("uses a sheet on the iPhone", async () => {
    const restoreWindow = onCompactIOS();
    try {
      const user = userEvent.setup();
      renderRows();
      await user.click(screen.getByRole("button", { name: "Restore a backup" }));
      const sheet = await screen.findByRole("dialog", { name: "Restore this backup?" });
      expect(sheet).toHaveAttribute("data-slot", "bottom-sheet");
      await user.click(within(sheet).getByRole("button", { name: "Restore" }));
      expect(Backup.Restore).toHaveBeenCalledWith(7, "opened-1");
    } finally {
      restoreWindow();
    }
  });
});

it("words every error code differently", () => {
  const codes = ["kids_profile", "synced", "invalid", "newer", "expired", "failed"];
  const said = codes.map(
    (code) => backupProblem(new Error("x", { cause: { code } }), "restore").description,
  );
  expect(new Set(said).size).toBe(codes.length);
});

it("isn't there for a kids profile", () => {
  renderRows({ kids: true });
  expect(screen.queryByRole("button")).toBeNull();
  expect(screen.queryByText("Backup")).toBeNull();
});

afterEach(() => vi.mocked(Backup.Open).mockClear());
