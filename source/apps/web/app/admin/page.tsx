import { AdminDashboard } from "@/components/admin/admin-dashboard";
import { readAdminDashboard } from "@/lib/admin-dashboard-read";

export const metadata = { title: "대시보드" };

export default async function AdminPage() {
  return <AdminDashboard vm={await readAdminDashboard()} />;
}
