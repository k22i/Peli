import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CancellablePromise } from "@wailsio/runtime";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Service as Notify } from "@bindings/notify";
import { Service as Store } from "@bindings/store";
import { NotificationRows } from "@/components/settings/notification-rows";
import { profileSettingsQuery } from "@/lib/settings";
import { profileSettings } from "@/test/fixtures";

vi.mock("@bindings/store", () => ({
  Service: {
    ProfileSettings: vi.fn<() => Promise<unknown>>(),
    SaveProfileSettings: vi.fn<() => Promise<void>>(async () => {}),
  },
}));

const answers = (permission: string, request = permission) => {
  vi.mocked(Notify.Permission).mockImplementation(() => CancellablePromise.resolve(permission));
  vi.mocked(Notify.Request).mockImplementation(() => CancellablePromise.resolve(request));
};

function renderRows() {
  const client = new QueryClient();
  const settings = profileSettings();
  vi.mocked(Store.ProfileSettings).mockImplementation(() => CancellablePromise.resolve(settings));
  client.setQueryData(profileSettingsQuery(1).queryKey, settings);
  return render(
    <QueryClientProvider client={client}>
      <NotificationRows profileId={1} />
    </QueryClientProvider>,
  );
}

const toggle = () => screen.findByRole("switch", { name: "New episode notifications" });

beforeEach(() => {
  vi.mocked(Store.SaveProfileSettings).mockClear();
  vi.mocked(Notify.Request).mockClear();
});

describe("NotificationRows", () => {
  it("asks for permission, then turns on", async () => {
    answers("undetermined", "granted");
    renderRows();
    await userEvent.click(await toggle());
    await waitFor(() =>
      expect(Store.SaveProfileSettings).toHaveBeenCalledWith(
        1,
        profileSettings({ episodeNotifications: true }),
      ),
    );
    expect(Notify.Request).toHaveBeenCalled();
  });

  it("stays off and says where to allow it when declined", async () => {
    answers("undetermined", "denied");
    renderRows();
    await userEvent.click(await toggle());
    expect(await screen.findByText(/macOS System Settings/)).toBeInTheDocument();
    expect(await toggle()).not.toBeChecked();
    expect(Store.SaveProfileSettings).not.toHaveBeenCalled();
  });

  it("is hidden where the system can't notify", async () => {
    answers("unsupported");
    const { container } = renderRows();
    await waitFor(() => expect(Notify.Permission).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });
});
