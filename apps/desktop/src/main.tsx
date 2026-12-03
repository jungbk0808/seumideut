import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";

const FullMemoApp = lazy(() => import("./cloud/FullMemoApp"));
const isFullWindow = new URLSearchParams(window.location.search).get("view") === "full";

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {isFullWindow ? <Suspense><FullMemoApp /></Suspense> : <App />}
  </React.StrictMode>,
);
