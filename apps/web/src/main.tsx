import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Failure, retry } from "@vidya/shared";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { Navigate, Route, Routes, createBrowserRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { Spinner } from "./common/states";
import { Toaster } from "./components/ui/sonner";
import "./i18n";
import "./index.css";

// Two separate downloads: a school never loads the owner's panel
const Admin = lazy(() => import("./admin"));
const Super = lazy(() => import("./super"));

/** A part of the app went off while the panel was open: ask again what the school has, and the menu follows. */
const onError = (e: Error) => {
  if (e instanceof Failure && e.code === "module_off") void client.invalidateQueries({ queryKey: ["admin", "me"] });
};
const client: QueryClient = new QueryClient({
  queryCache: new QueryCache({ onError }),
  mutationCache: new MutationCache({ onError }),
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry,
      networkMode: "always",
    },
    mutations: { networkMode: "always" },
  },
});

// Only this kind of router can ask before a page with unsaved changes is left, see AskLeave
const router = createBrowserRouter([{
  path: "*",
  element: (
    <Suspense fallback={<Spinner />}>
      <Routes>
        <Route path="/admin/*" element={<Admin />} />
        <Route path="/super/*" element={<Super />} />
        <Route path="*" element={<Navigate to="/admin" replace />} />
      </Routes>
    </Suspense>
  ),
}]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
      <Toaster position="top-center" />
    </QueryClientProvider>
  </StrictMode>,
);
