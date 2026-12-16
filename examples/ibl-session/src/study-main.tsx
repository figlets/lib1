import { createRoot } from "react-dom/client";
import { FigletsProvider } from "@figlets/lib1/core";
import "@figlets/lib1/layout";
import { StudyApp } from "./study-app";

createRoot(document.getElementById("root")!).render(<FigletsProvider><StudyApp /></FigletsProvider>);
