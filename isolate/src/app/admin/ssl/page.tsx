import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** SSL moved under Server settings — keep the old URL working. */
export default function AdminSslPage() {
  redirect("/admin/settings/ssl");
}
