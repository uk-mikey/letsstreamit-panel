import Link from "next/link";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/lib/auth";
import { kindLabel, listForUser, removeForUser } from "@/lib/listen-later";

export const dynamic = "force-dynamic";

/**
 * The listener's own queue (src/lib/listen-later.ts).
 *
 * One page, grouped by kind, with the episode or recording a click away. Items
 * that carry an offline URL get a download link, which is what makes a saved
 * show survive a commute with no signal — a live stream cannot be downloaded,
 * an episode can.
 */
export default async function ListenLaterPage() {
  const user = await requireUser();
  const items = await listForUser(user.id);

  async function remove(formData: FormData) {
    "use server";
    const current = await requireUser();
    const id = String(formData.get("id") || "");
    if (id) await removeForUser(current.id, id);
    revalidatePath("/dashboard/listen-later");
  }

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <span aria-hidden className="text-xl leading-none">🔖</span>
            Listen later
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-muted">
            Episodes and recordings you saved from a station page. A saved episode with a download
            keeps working offline; live radio does not.
          </p>
        </div>
        <span className="text-xs uppercase tracking-widest text-muted">{items.length} saved</span>
      </header>

      {items.length === 0 ? (
        <div className="card p-6">
          <p className="text-sm text-muted">
            Nothing saved yet. On a station&rsquo;s episodes page, press{" "}
            <strong>Save for later</strong> and it lands here.
          </p>
          <Link className="btn btn-ghost mt-4 !py-1.5 !text-xs" href="/stations">
            Find a station
          </Link>
        </div>
      ) : (
        <ul className="space-y-3">
          {items.map((item) => (
            <li key={item.id} className="card flex flex-wrap items-center gap-4 p-4">
              <div className="min-w-0 flex-1">
                <span className="badge">{kindLabel(item.kind)}</span>
                <Link href={item.href} className="mt-1 block truncate font-semibold hover:underline">
                  {item.title}
                </Link>
                {item.subtitle ? <p className="truncate text-sm text-muted">{item.subtitle}</p> : null}
                <p className="mt-1 text-xs text-muted">
                  Saved {new Date(item.createdAt).toLocaleDateString()}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {item.offlineUrl ? (
                  <a className="btn btn-ghost !py-1 !text-xs" href={item.offlineUrl} download>
                    Offline copy
                  </a>
                ) : null}
                <form action={remove}>
                  <input type="hidden" name="id" value={item.id} />
                  <button className="btn btn-danger !py-1 !text-xs" type="submit">
                    Remove
                  </button>
                </form>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
