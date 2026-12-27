import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";

import { Service as Account, type Server } from "@bindings/account";
import { t } from "@/lib/i18n";

// The backend Peli signs in to (#34): Nuvio's, or the user's own
// Nuvio-compatible server, such as a self-hosted one. Go keeps the URL in the
// store and the key, if any, in the keychain; the key never comes back here.
export const serverQuery = queryOptions({
  queryKey: ["server"],
  queryFn: () => Account.Server(),
  staleTime: Number.POSITIVE_INFINITY,
});

// The address to show for a server: its host, and its path if it has one.
export function serverName(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return pathname === "/" ? host : host + pathname;
  } catch {
    return url;
  }
}

// What the user typed for their own server. An empty url is Nuvio's server.
export type ServerInput = { url: string; key: string };

// Checks that a server answers as a Nuvio backend and takes the key, without
// switching to it.
export function useTestServer() {
  return useMutation({
    mutationFn: ({ url, key }: ServerInput) => Account.TestServer(url, key),
  });
}

// Switches server. Go checks it first; switching to another server signs out
// and removes the account's profiles and the cache, as signing out does, so
// the in-memory cache goes too.
export function useSetServer() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ url, key }: ServerInput) => Account.SetServer(url, key),
    onSuccess: (server: Server) => {
      const before = queryClient.getQueryData(serverQuery.queryKey);
      if (before?.url !== server.url) queryClient.clear();
      queryClient.setQueryData(serverQuery.queryKey, server);
    },
  });
}

// The codes internal/account gives a failed server check or switch.
const serverErrorCodes = [
  "invalid_server_url",
  "invalid_server_key",
  "not_nuvio_server",
  "server_key_refused",
  "unreachable",
  "unavailable",
  "rate_limited",
  "keychain_unavailable",
  "parent_pin_required",
] as const;

export type ServerProblem = {
  // The field it belongs under, if one.
  field?: "url" | "key";
  title: string;
  description: string;
};

// What to tell the user when a server check or switch fails.
export function serverProblem(error: Error): ServerProblem {
  const cause: unknown = error.cause;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause
      ? serverErrorCodes.find((c) => c === cause.code)
      : undefined;
  switch (code) {
    case "invalid_server_url":
      return {
        field: "url",
        title: t("That isn’t a server address"),
        description: t("Enter the full address, starting with https:// or http://."),
      };
    case "invalid_server_key":
      return {
        field: "key",
        title: t("That isn’t a key"),
        description: t("A key has no spaces. Paste it again from your server’s settings."),
      };
    case "server_key_refused":
      return {
        field: "key",
        title: t("The server refused the key"),
        description: t("Use the server’s publishable (anon) key, or leave it empty."),
      };
    case "not_nuvio_server":
      return {
        title: t("That isn’t a Nuvio server"),
        description: t(
          "It answered, but not as a Nuvio backend. Check the address. If the server doesn’t publish its key, enter it.",
        ),
      };
    case "unreachable":
      return {
        title: t("Can’t reach the server"),
        description: t("Check the address and your connection, and that the server is running."),
      };
    case "unavailable":
    case "rate_limited":
      return {
        title: t("The server isn’t answering"),
        description: t("It returned an error. Try again in a minute."),
      };
    case "keychain_unavailable":
      return { title: t("A key needs a keychain"), description: error.message };
    case "parent_pin_required":
      return {
        title: t("A kids profile is in use"),
        description: t("The parent PIN is needed to switch servers."),
      };
    default:
      return { title: t("Couldn’t switch server"), description: error.message };
  }
}
