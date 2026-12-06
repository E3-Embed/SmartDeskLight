import type { Metadata } from "next";
import { UserApp } from "@/components/user-view";

export const metadata: Metadata = {
  title: "SmartDeskLight · My Lamp",
  description:
    "Everyday lighting controls, activity scenes, and desk comfort for SmartDeskLight.",
};

export default function UserPage() {
  return <UserApp />;
}
