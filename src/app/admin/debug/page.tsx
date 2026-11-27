import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Debug — Server settings",
  description: "Runtime diagnostics for this panel install.",
};

/** Debug moved under Server settings — keep the old URL working. */
export default function AdminDebugPage() {
  redirect("/admin/settings/debug");
}
