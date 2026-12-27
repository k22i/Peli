import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { LanguageRow } from "@/components/settings/language-row";
import { applyLanguage } from "@/lib/i18n";

const store = vi.hoisted(() => ({
  save: vi.fn<(settings: { language: string }) => Promise<void>>(async () => {}),
  playing: false,
}));

vi.mock("@bindings/store", () => ({
  Service: {
    DeviceSettings: async () => ({ language: "" }),
    SaveDeviceSettings: store.save,
  },
}));
vi.mock("@bindings/player", () => ({
  Service: { Snapshot: async () => ({ active: store.playing }) },
}));
vi.mock("@/lib/i18n", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  applyLanguage: vi.fn<(choice: string) => void>(),
}));

async function pick(name: string) {
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LanguageRow />
    </QueryClientProvider>,
  );
  const select = screen.getByRole("combobox", { name: "App language" });
  await waitFor(() => expect(select).toBeEnabled());
  await user.click(select);
  await user.click(await screen.findByRole("option", { name }));
}

beforeEach(() => {
  store.playing = false;
  store.save.mockClear();
  vi.mocked(applyLanguage).mockClear();
});

describe("LanguageRow", () => {
  it("saves the language, then reloads in it", async () => {
    await pick("Français");
    await waitFor(() => expect(applyLanguage).toHaveBeenCalledWith("fr"));
    expect(store.save).toHaveBeenCalledWith({ language: "fr" });
  });

  it("changes nothing while something plays", async () => {
    store.playing = true;
    await pick("Deutsch");
    // The pick is asked about the player first; give it that turn.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.save).not.toHaveBeenCalled();
    expect(applyLanguage).not.toHaveBeenCalled();
  });
});
