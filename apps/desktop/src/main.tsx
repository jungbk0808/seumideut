import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "./styles.css";

const FullMemoApp = lazy(() => import("./cloud/FullMemoApp"));

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <Suspense><FullMemoApp /></Suspense>
  </React.StrictMode>,
);
