import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { retry } from "@vidya/shared";
import { StrictMode, Suspense, lazy } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router";
import { Spinner } from "./common/states";
import { Toaster } from "./components/ui/sonner";
import "./i18n";
import "./index.css";

// Two separate downloads: a school never loads the owner's panel
const Admin = lazy(() => import("./admin"));
const Super = lazy(() => import("./super"));

const client = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry,
      networkMode: "always",
    },
    mutations: { networkMode: "always" },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <Suspense fallback={<Spinner />}>
          <Routes>
            <Route path="/admin/*" element={<Admin />} />
            <Route path="/super/*" element={<Super />} />
            <Route path="*" element={<Navigate to="/admin" replace />} />
          </Routes>
        </Suspense>
      </BrowserRouter>
      <Toaster position="top-center" />
    </QueryClientProvider>
  </StrictMode>,
);
