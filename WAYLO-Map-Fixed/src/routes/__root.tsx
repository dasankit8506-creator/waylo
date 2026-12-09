import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Outlet, Link, createRootRouteWithContext, HeadContent, Scripts } from "@tanstack/react-router";
import { useEffect, type ReactNode } from "react";
import appCss from "../styles.css?url";

function NotFoundComponent() {
  return <div className="flex min-h-screen items-center justify-center bg-white px-4"><div className="text-center"><h1 className="text-6xl font-bold">404</h1><p className="mt-3">This WAYLO page could not be found.</p><Link to="/" className="mt-5 inline-block rounded-xl bg-orange-500 px-5 py-3 text-white">Back to map</Link></div></div>;
}
export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { title: "WAYLO — Find your way. Even offline." },
      { name: "description", content: "WAYLO is an independent map and navigation experience by Ankit Das." },
      { name: "author", content: "Ankit Das" },
      { name: "theme-color", content: "#fff8eb" },
      { property: "og:title", content: "WAYLO Maps" },
      { property: "og:description", content: "Find your way. Even offline." },
    ],
    links: [{ rel: "stylesheet", href: appCss }, { rel: "icon", href: "/icons/waylo.svg", type: "image/svg+xml" }, { rel: "manifest", href: "/manifest.webmanifest" }]
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
});
function RootShell({ children }: { children: ReactNode }) {
  useEffect(() => { if ("serviceWorker" in navigator && import.meta.env.PROD) navigator.serviceWorker.register("/sw.js").catch(() => {}); }, []);
  return <html lang="en"><head><HeadContent /></head><body>{children}<Scripts /></body></html>;
}
function RootComponent() {
  const { queryClient } = Route.useRouteContext();
  return <QueryClientProvider client={queryClient}><Outlet /></QueryClientProvider>;
}
