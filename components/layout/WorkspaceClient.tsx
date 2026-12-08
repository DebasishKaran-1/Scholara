"use client";
import dynamic from "next/dynamic";

// The workspace reads localStorage during initialisation, so it only renders in the browser.
const Workspace = dynamic(() => import("./Workspace"), {
  ssr: false,
  loading: () => <div className="h-dvh bg-bg" aria-busy="true" />,
});

export default function WorkspaceClient() {
  return <Workspace />;
}
