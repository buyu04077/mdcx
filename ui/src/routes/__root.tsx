import { createRootRoute, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { client } from "@/client/client.gen";
import { getWebSocketConnections } from "@/client/sdk.gen";
import { WebSocketProvider } from "@/contexts/WebSocketProvider";
import Layout from "../components/Layout";

export const Route = createRootRoute({
  component: () => {
    const navigate = useNavigate();
    const location = useLocation();
    const apiKey = localStorage.getItem("apiKey");
    const [_isValidated, setIsValidated] = useState(false);
    const isAuthPage = location.pathname === "/auth";

    useEffect(() => {
      if (isAuthPage) {
        return;
      }
      if (apiKey) {
        client.setConfig({ baseURL: import.meta.env.PROD ? "" : import.meta.env.PUBLIC_DEV_API_URL, auth: apiKey });
        getWebSocketConnections()
          .then(() => {
            setIsValidated(true);
          })
          .catch((e) => {
            console.error("Failed to fetch connections:", e);
            localStorage.removeItem("apiKey");
            navigate({ to: "/auth", replace: true });
          });
      } else {
        navigate({ to: "/auth", replace: true });
      }
    }, [apiKey, navigate, isAuthPage]);

    if (isAuthPage) return <Outlet />;
    if (!apiKey) return null;

    return (
      <WebSocketProvider>
        <Layout>
          <Outlet />
        </Layout>
      </WebSocketProvider>
    );
  },
});
