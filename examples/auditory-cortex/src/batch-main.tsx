import { createRoot } from "react-dom/client";
import { FigletsProvider } from "@figlets/lib1/core";
import "@figlets/lib1/layout";
import { BatchApp } from "./batch";

createRoot(document.getElementById("root")!).render(<FigletsProvider><BatchApp /></FigletsProvider>);
