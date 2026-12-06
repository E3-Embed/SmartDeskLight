import type { Metadata } from "next";
import { UserStudioApp } from "@/components/user-studio-view";

export const metadata: Metadata = {
  title: "SmartDeskLight · Studio",
  description:
    "Full-canvas lighting studio with live optical diagram, presence readout, and side controls for SmartDeskLight.",
};

export default function UserStudioPage() {
  return <UserStudioApp />;
}
