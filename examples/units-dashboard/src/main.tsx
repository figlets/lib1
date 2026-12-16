import { createRoot } from "react-dom/client";
import { FigletsProvider } from "@figlets/lib1/core";
import "@figlets/lib1/layout";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<FigletsProvider><App /></FigletsProvider>);
