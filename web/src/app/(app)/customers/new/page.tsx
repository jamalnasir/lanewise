import { api, type Member } from "@/lib/api";

import { CustomerEditor } from "../CustomerEditor";

export const metadata = { title: "New customer" };

export default async function NewCustomerPage() {
  let members: Member[] = [];
  try {
    members = await api.members();
  } catch {
    // The owner select stays empty; everything else still works.
  }
  return <CustomerEditor members={members.map((m) => ({ id: m.user_id, name: m.name || m.email }))} />;
}
