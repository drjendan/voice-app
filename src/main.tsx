import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { resetPage } from "./lib/supabase";
import { ResetPassword } from "./auth/RecoveryPages";
import App from "./App";
import { AuthProvider } from "./auth/AuthProvider";
import "./styles.css";
import "./milestone1.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <BrowserRouter>
      {resetPage ? <ResetPassword/> : <AuthProvider><App /></AuthProvider>}
    </BrowserRouter>
  </React.StrictMode>,
);
