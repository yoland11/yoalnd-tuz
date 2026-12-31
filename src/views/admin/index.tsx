import { lazy, Suspense, useEffect, useState } from "react";
import { Switch, Route, useLocation, useSearch, Redirect } from "wouter";
import { Loader2 } from "lucide-react";
import {
  fetchAdminMe,
  logoutAdmin,
  hasPerm,
  getCachedAdminMe,
  type AdminMe,
  type Permission,
} from "./_lib";
import { AdminLayout, NoPermission, ADMIN_NAV } from "./_layout";
import AdminLogin from "./login";
import { SessionDevicesPanel } from "@/components/session-devices";
import { SessionLoadError } from "@/components/session-load-error";

const DashboardPage = lazy(() => import("./dashboard"));
const NotificationsPage = lazy(() => import("./notifications"));
const OrdersPage = lazy(() => import("./orders"));
const BookingCenterPage = lazy(() => import("./booking-center"));
const EquipmentRentalsPage = lazy(() => import("./equipment-rentals"));
const SoundCenterPage = lazy(() => import("./sound-center"));
const InvoicePage = lazy(() => import("./invoice"));
const CalendarPage = lazy(() => import("./calendar"));
const QrOrdersPage = lazy(() => import("./qr-orders"));
const ArchivePage = lazy(() => import("./archive"));
const ServicesPage = lazy(() => import("./services"));
const AdminKoshasPage = lazy(() => import("./koshas"));
const KoshaPackagesPage = lazy(() => import("./kosha-packages"));
const AdminKoshaBookingsPage = lazy(() => import("./kosha-bookings"));
const KoshaFinancePage = lazy(() => import("./kosha-finance"));
const KoshatTasksPage = lazy(() => import("./koshat-tasks"));
const KoshaCollectionsPage = lazy(() => import("./kosha-collections"));
const ProductsPage = lazy(() => import("./products"));
const ProductDetailsPage = lazy(() => import("./product-details"));
const WorkCommandsPage = lazy(() => import("./work-commands"));
const ProductLookupPage = lazy(() => import("./product-lookup"));
const ProductBundlesPage = lazy(() => import("./product-bundles"));
const BouquetDesignerAdminPage = lazy(() => import("./bouquet-designer"));
const CategoriesPage = lazy(() => import("./categories"));
const BarcodesPage = lazy(() => import("./barcodes"));
const PrintLabelsPage = lazy(() => import("./print-labels"));
const AssetNewPage = lazy(() => import("./asset-new"));
const AssetSalesPage = lazy(() => import("./asset-sales"));
const AssetGatePage = lazy(() => import("./asset-gate"));
const AssetReportsPage = lazy(() => import("./asset-reports"));
const CustodyGroupsPage = lazy(() => import("./custody-groups"));
const DepreciationCategoriesPage = lazy(() => import("./depreciation-categories"));
const DepreciationPage = lazy(() => import("./depreciation"));
const InventoryAlertsPage = lazy(() => import("./inventory-alerts"));
const InventoryValueReportPage = lazy(() => import("./inventory-value-report"));
const ProductionPage = lazy(() => import("./production"));
const ProductionReportsPage = lazy(() => import("./production-reports"));
const ReservedStockPage = lazy(() => import("./reserved-stock"));
const WarehousesPage = lazy(() => import("./warehouses"));
const POSPage = lazy(() => import("./pos"));
const WholesalePage = lazy(() => import("./wholesale"));
const SalesPage = lazy(() => import("./sales"));
const PurchasesPage = lazy(() => import("./purchases"));
const SuppliersPage = lazy(() => import("./suppliers"));
const ReportsPage = lazy(() => import("./reports"));
const DailyFinancialReportPage = lazy(() => import("./daily-report"));
const DailyCashReportsPage = lazy(() =>
  import("./daily-cash").then((module) => ({
    default: module.DailyCashReportsPage,
  })),
);
const DailyCashReconciliationPage = lazy(() =>
  import("./daily-cash").then((module) => ({
    default: module.DailyCashReconciliationPage,
  })),
);
const CouponsPage = lazy(() => import("./coupons"));
const GalleryPage = lazy(() => import("./gallery"));
const DeliveryPage = lazy(() => import("./delivery"));
const DeliveryOrdersPage = lazy(() => import("./delivery-orders"));
const SystemHealthPage = lazy(() => import("./system-health"));
const LocalServerPage = lazy(() => import("./local-server"));
const PhotographyOperationsPage = lazy(() => import("./photography-operations"));
const PhotographyProductionPage = lazy(() => import("./photography-production"));
const AlbumsPage = lazy(() => import("./albums"));
const RecycleBinPage = lazy(() => import("./recycle-bin"));
const DocumentScannerPage = lazy(() => import("./document-scanner"));
const DocumentLibraryPage = lazy(() => import("./document-library"));
const CustomersPage = lazy(() => import("./customers"));
const CustomerFollowupsPage = lazy(() => import("./customer-followups"));
const AiCustomerServicePage = lazy(() => import("./ai-customer-service"));
const LoyaltyPage = lazy(() => import("./loyalty"));
const CrewsPage = lazy(() => import("./crews"));
const StaffPage = lazy(() => import("./staff"));
const EmployeeAdvancesPage = lazy(() => import("./employee-advances"));
const ActivityLogPage = lazy(() => import("./activity-log"));
const TasksPage = lazy(() => import("./tasks"));
const AttendancePage = lazy(() => import("./attendance"));
const MessagesPage = lazy(() => import("./messages"));
const CustomerActivityPage = lazy(() => import("./customer-activity"));
const AccountingPage = lazy(() => import("./accounting"));
const FinanceDashboardPage = lazy(() =>
  import("./finance").then((module) => ({
    default: module.FinanceDashboardPage,
  })),
);
const FinanceReportsPage = lazy(() =>
  import("./finance").then((module) => ({
    default: module.FinanceReportsPage,
  })),
);
const MasterCashBoxPage = lazy(() => import("./master-cash"));
const EmployeePerformancePage = lazy(() => import("./employee-performance"));
const EmployeeSalariesPage = lazy(() => import("./employee-salaries"));
const SimpleSalariesPage = lazy(() => import("./simple-salaries"));
const ExecutivePage = lazy(() => import("./executive"));
const EventBrainPage = lazy(() => import("./event-brain"));
const WorkspacePage = lazy(() => import("./workspace"));
const InvitationStudioPage = lazy(() => import("./invitations"));
const CateringCenterPage = lazy(() => import("./catering"));
const CateringPOSPage = lazy(() => import("./catering").then((module) => ({ default: module.CateringPOSPage })));
const CustomerHubPage = lazy(() => import("./smart-customer-search"));
const FinancialRequestPage = lazy(() =>
  import("./master-cash").then((module) => ({
    default: module.FinancialRequestPage,
  })),
);
const ExpensesPage = lazy(() => import("./expenses"));
const ExpenseCategoriesPage = lazy(() =>
  import("./expenses").then((module) => ({
    default: module.ExpenseCategoriesPage,
  })),
);
const WhatsappPage = lazy(() => import("./whatsapp"));
const TelegramSettingsPage = lazy(() => import("./telegram"));
const BackupPage = lazy(() => import("./backup"));
const SettingsPage = lazy(() => import("./settings"));
const PrinterSettingsPage = lazy(() => import("./printer-settings"));
const PrintQueuePage = lazy(() => import("./print-queue"));
const InvoiceDesignerPage = lazy(() => import("./invoice-designer"));
const InstallmentsPage = lazy(() => import("./installments"));
const ApprovalCenterPage = lazy(() => import("./operations"));
const DocumentCenterPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.DocumentCenterPage,
  })),
);
const LiveOperationsPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.LiveOperationsPage,
  })),
);
const SmartSearchPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.SmartSearchPage,
  })),
);
const BusinessAnalyticsPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.BusinessAnalyticsPage,
  })),
);
const WarehouseTransfersPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.WarehouseTransfersPage,
  })),
);
const AssetsPage = lazy(() =>
  import("./operations").then((module) => ({ default: module.AssetsPage })),
);
const PenaltiesReportPage = lazy(() => import("./penalties-report"));
const PreparationPage = lazy(() => import("./preparation"));
const AssetMovementsPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.AssetMovementsPage,
  })),
);
const MaintenanceSchedulerPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.MaintenanceSchedulerPage,
  })),
);
const PurchaseComparisonPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.PurchaseComparisonPage,
  })),
);
const DisasterRecoveryPage = lazy(() =>
  import("./operations").then((module) => ({
    default: module.DisasterRecoveryPage,
  })),
);
const TimelinesPage = lazy(() =>
  import("./operations").then((module) => ({ default: module.TimelinesPage })),
);
const EnterpriseCommandCenterPage = lazy(() => import("./enterprise"));
const VehiclesPage = lazy(() => import("./vehicles"));
const SalesReturnsPage = lazy(() => import("./sales-returns"));
const ReportDesignerPage = lazy(() =>
  import("./report-designer").then((module) => ({
    default: module.ReportDesignerPage,
  })),
);
const SyncCenterPage = lazy(() => import("./sync-center"));
const GraduationAdminPage = lazy(() => import("./graduation"));
const ResearchCenterPage = lazy(() => import("./research-center"));

// Any graduation permission (module gate or a granular sub-permission) may open
// the Graduation Management Center; sub-pages gate themselves via nav perms.
const GRADUATION_PERMS: Permission[] = [
  "graduation",
  "graduation_production",
  "graduation_printing",
  "graduation_embroidery",
  "graduation_cashier",
  "graduation_manager",
  "graduation_warehouse",
  "graduation.view",
  "graduation.create",
  "graduation.edit",
  "graduation.delete",
  "graduation.group.manage",
  "graduation.student.manage",
  "graduation.template.view",
  "graduation.package.manage",
  "graduation.price.edit",
  "graduation.discount.apply",
  "graduation.measurement.update",
  "graduation.preview.manage",
  "graduation.approval.manage",
  "graduation.packaging.scan",
  "graduation.packaging.override",
  "graduation.inventory.view",
  "graduation.reports.view",
  "graduation.settings.manage",
  "graduation.group.create",
  "graduation.group.edit",
  "graduation.student.add",
  "graduation.student.delete",
  "graduation.template.manage",
  "graduation.payment.receive",
  "graduation.receipt.print",
  "graduation.production.update",
  "graduation.delivery.confirm",
  "graduation.report.view",
];
const RESEARCH_PERMS: Permission[] = [
  "research", "research.view", "research.create", "research.edit",
  "research.archive", "research.assign", "research.sources.manage",
  "research.ai.use", "research.chapters.manage", "research.files.manage",
  "research.plagiarism.manage", "research.citations.manage",
  "research.financials.view", "research.payment.receive",
  "research.reports.view", "research.settings.manage",
];

function Guard({
  me,
  perm,
  anyPerm,
  children,
}: {
  me: AdminMe;
  perm?: Permission;
  anyPerm?: Permission[];
  children: React.ReactNode;
}) {
  const allowed = anyPerm
    ? anyPerm.some((p) => hasPerm(me, p))
    : hasPerm(me, perm ?? null);
  if (!allowed) return <NoPermission />;
  return <>{children}</>;
}

export function invoiceRoutePermission(type: string | null): "orders" | "invoices" {
  return type === "kosha" ? "orders" : "invoices";
}

function InvoiceRoutePage({ me }: { me: AdminMe }) {
  const type = new URLSearchParams(useSearch()).get("type");
  return <Guard me={me} perm={invoiceRoutePermission(type)}><InvoicePage /></Guard>;
}

function AdminPageLoader() {
  return (
    <div className="min-h-[320px] flex items-center justify-center" dir="rtl">
      <Loader2 className="w-7 h-7 text-primary animate-spin" />
    </div>
  );
}

export default function Admin() {
  const [location] = useLocation();
  const cached = getCachedAdminMe();
  const [me, setMe] = useState<AdminMe | null>(() =>
    cached !== undefined ? cached : null,
  );
  const [loading, setLoading] = useState(() => cached === undefined);
  const [sessionError, setSessionError] = useState<unknown>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [, setLocation] = useLocation();

  useEffect(() => {
    // If we already have a cached result, skip the network round-trip on mount
    if (getCachedAdminMe() !== undefined) return;
    let alive = true;
    fetchAdminMe().then((u) => {
      if (!alive) return;
      setMe(u);
      setLoading(false);
      setSessionError(null);
    }).catch((cause) => {
      if (!alive) return;
      setSessionError(cause);
      setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [sessionAttempt]);

  // Login route is always reachable. Lift the authenticated user into state so the app
  // renders immediately after login (no manual refresh needed).
  if (location === "/admin/login")
    return (
      <AdminLogin
        onAuthed={(u) => {
          setMe(u);
          setLoading(false);
          setSessionError(null);
        }}
      />
    );

  if (sessionError) return <SessionLoadError error={sessionError} onRetry={() => { setSessionError(null); setLoading(true); setSessionAttempt((value) => value + 1); }} />;

  if (loading) {
    return (
      <div
        className="min-h-dvh bg-background flex items-center justify-center"
        dir="rtl"
      >
        <Loader2 className="w-8 h-8 text-primary animate-spin" />
      </div>
    );
  }

  // Not logged in → redirect to login
  if (!me) return <Redirect to="/admin/login" />;

  // /admin → /admin/dashboard
  if (location === "/admin" || location === "/admin/")
    return <Redirect to="/admin/dashboard" />;

  async function handleLogout() {
    await logoutAdmin();
    setMe(null);
    setLocation("/admin/login");
  }

  return (
    <AdminLayout me={me} onLogout={handleLogout}>
      <Suspense fallback={<AdminPageLoader />}>
        <Switch>
          <Route path="/admin/account">
            {() => (
              <div className="mx-auto max-w-2xl p-4" dir="rtl">
                <h1 className="mb-1 text-lg font-bold text-foreground">
                  حسابي والأجهزة
                </h1>
                <p className="mb-4 text-sm text-muted-foreground">
                  {me.fullName || me.username}
                </p>
                <SessionDevicesPanel
                  portal="admin"
                  onSwitched={() => {
                    setMe(null);
                    setLocation("/admin/login");
                  }}
                />
              </div>
            )}
          </Route>
          <Route path="/admin/dashboard">
            {() => (
              <Guard me={me} perm="dashboard">
                <DashboardPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/command-center">
            {() => (
              <Guard me={me} perm="dashboard">
                <EnterpriseCommandCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/sales-returns/:id/edit">
            {() => <Guard me={me} anyPerm={["sales_returns.create"]}><SalesReturnsPage /></Guard>}
          </Route>
          <Route path="/admin/sales-returns/new">
            {() => <Guard me={me} anyPerm={["sales_returns.create"]}><SalesReturnsPage /></Guard>}
          </Route>
          <Route path="/admin/sales-returns/:id">
            {() => <Guard me={me} anyPerm={["sales_returns.view", "sales_returns.create", "sales_returns.approve"]}><SalesReturnsPage /></Guard>}
          </Route>
          <Route path="/admin/sales-returns">
            {() => <Guard me={me} anyPerm={["sales_returns.view", "sales_returns.create", "sales_returns.approve"]}><SalesReturnsPage /></Guard>}
          </Route>
          <Route path="/admin/vehicles/:id">
            {() => <Guard me={me} perm="dashboard"><VehiclesPage /></Guard>}
          </Route>
          <Route path="/admin/vehicles">
            {() => <Guard me={me} perm="dashboard"><VehiclesPage /></Guard>}
          </Route>
          <Route path="/admin/notifications">
            {() => (
              <Guard me={me}>
                <NotificationsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/orders">
            {() => (
              <Guard me={me} perm="orders">
                <OrdersPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/bookings/rentals/:id">
            {() => <Guard me={me} anyPerm={["orders", "bookings", "rental_view", "rental_create", "rental_edit", "rental_approve", "rental_dispatch", "rental_return", "rental_inspect", "rental_payment", "rental_reports", "rental_settings"]}><EquipmentRentalsPage me={me} /></Guard>}
          </Route>
          <Route path="/admin/bookings/rentals">
            {() => <Guard me={me} anyPerm={["orders", "bookings", "rental_view", "rental_create", "rental_edit", "rental_approve", "rental_dispatch", "rental_return", "rental_inspect", "rental_payment", "rental_reports", "rental_settings"]}><EquipmentRentalsPage me={me} /></Guard>}
          </Route>
          <Route path="/admin/rental-orders">
            {() => <Redirect to={`/admin/bookings/rentals${Number(new URLSearchParams(window.location.search).get("order")) > 0 ? `/${Number(new URLSearchParams(window.location.search).get("order"))}` : ""}`} />}
          </Route>
          <Route path="/admin/bookings/:source/:id">
            {() => (
              <Guard me={me} perm="orders">
                <BookingCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/bookings">
            {() => (
              <Guard me={me} perm="orders">
                <BookingCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/sound-center">
            {() => (
              <Guard me={me} perm="orders">
                <SoundCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/invoice/:id">
            {() => <InvoiceRoutePage me={me} />}
          </Route>
          <Route path="/admin/calendar">
            {() => (
              <Guard me={me} perm="orders">
                <CalendarPage canViewInvoices={hasPerm(me, "invoices")} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/qr-orders">
            {() => (
              <Guard me={me} perm="orders">
                <QrOrdersPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/archive">
            {() => (
              <Guard me={me} perm="orders">
                <ArchivePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/services">
            {() => (
              <Guard me={me} perm="services">
                <ServicesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/koshas/new">
            {() => (
              <Guard me={me} perm="services">
                <AdminKoshasPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/koshas/:id/edit">
            {() => (
              <Guard me={me} perm="services">
                <AdminKoshasPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/koshas">
            {() => (
              <Guard me={me} perm="services">
                <AdminKoshasPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/koshas/:section">
            {() => (
              <Guard me={me} perm="services">
                <AdminKoshasPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/kosha-packages">
            {() => (
              <Guard me={me} perm="services">
                <KoshaPackagesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/kosha-bookings">
            {() => (
              <Guard me={me} perm="orders">
                <AdminKoshaBookingsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/kosha-finance/:id">
            {() => (
              <Guard me={me} perm="accounting">
                <KoshaFinancePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/kosha-finance">
            {() => (
              <Guard me={me} perm="accounting">
                <KoshaFinancePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/kosha-collections">
            {() => (
              <Guard me={me} perm="accounting">
                <KoshaCollectionsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/graduation/:section">
            {() => (
              <Guard me={me} anyPerm={GRADUATION_PERMS}>
                <GraduationAdminPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/graduation">
            {() => (
              <Guard me={me} anyPerm={GRADUATION_PERMS}>
                <GraduationAdminPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/research/:section">
            {() => (
              <Guard me={me} anyPerm={RESEARCH_PERMS}>
                <ResearchCenterPage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/research">
            {() => (
              <Guard me={me} anyPerm={RESEARCH_PERMS}>
                <ResearchCenterPage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/work-commands">
            {() => (
              <Guard me={me} anyPerm={["tasks", "booking_tasks_manage", "staff"]}>
                <WorkCommandsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/products/:id">
            {() => (
              <Guard me={me} perm="products">
                <ProductDetailsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/products">
            {() => (
              <Guard me={me} perm="products">
                <ProductsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/products-lookup">
            {() => (
              <Guard me={me} anyPerm={["products", "invoices", "accounting"]}>
                <ProductLookupPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/bouquet-designer">
            {() => (
              <Guard me={me} anyPerm={["bouquet.admin.view", "bouquet.components.create", "bouquet.components.edit", "bouquet.accessories.manage", "bouquet.templates.manage", "products"]}>
                <BouquetDesignerAdminPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/categories">
            {() => (
              <Guard me={me} perm="products">
                <CategoriesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/barcodes">
            {() => (
              <Guard me={me} perm="products">
                <BarcodesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/print-labels">
            {() => (
              <Guard me={me} perm="products">
                <PrintLabelsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/production/reports">
            {() => (
              <Guard me={me} anyPerm={["production_view", "products"]}>
                <ProductionReportsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/reserved-stock">
            {() => (
              <Guard me={me} perm="products">
                <ReservedStockPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/production">
            {() => (
              <Guard me={me} anyPerm={["production_view", "products"]}>
                <ProductionPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/inventory-alerts">
            {() => (
              <Guard me={me} perm="products">
                <InventoryAlertsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/inventory-value">
            {() => (
              <Guard me={me} perm="products">
                <InventoryValueReportPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/pos">
            {() => (
              <Guard me={me} perm="invoices">
                <POSPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/wholesale">
            {() => (
              <Guard me={me} perm="invoices">
                <WholesalePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/sales">
            {() => (
              <Guard me={me} perm="invoices">
                <SalesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/purchases">
            {() => (
              <Guard me={me} perm="accounting">
                <PurchasesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/reports/daily">
            {() => (
              <Guard me={me} perm="accounting">
                <DailyFinancialReportPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/reports">
            {() => (
              <Guard me={me} perm="accounting">
                <ReportsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance">
            {() => (
              <Guard me={me} perm="accounting">
                <FinanceDashboardPage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/koshat-tasks">
            {() => (
              <Guard me={me} anyPerm={["koshat_tasks.view_all", "koshat_tasks.assign", "orders"]}>
                <KoshatTasksPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/product-bundles">
            {() => <Guard me={me} perm="products"><ProductBundlesPage /></Guard>}
          </Route>
          <Route path="/admin/installments">
            {() => <Guard me={me} perm="installments.view"><InstallmentsPage /></Guard>}
          </Route>
          <Route path="/admin/finance/daily-report">
            {() => (
              <Guard me={me} perm="accounting">
                <DailyCashReportsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance/reconciliation">
            {() => (
              <Guard me={me} perm="accounting">
                <DailyCashReconciliationPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance/master-cash">
            {() => (
              <Guard me={me} perm="accounting">
                <MasterCashBoxPage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance/loans">
            {() => <Redirect to="/admin/finance" />}
          </Route>
          <Route path="/admin/financial-approvals">
            {() => (
              <Guard me={me} perm="accounting">
                <MasterCashBoxPage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/employee-performance">
            {() => (
              <Guard me={me} perm="staff">
                <EmployeePerformancePage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/workspace">
            {() => (
              <Guard me={me} perm="dashboard">
                <WorkspacePage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/invitations/:id">
            {() => (
              <Guard me={me} perm="koshas">
                <InvitationStudioPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/invitations">
            {() => (
              <Guard me={me} perm="koshas">
                <InvitationStudioPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/catering/pos">
            {() => (
              <Guard me={me} anyPerm={["catering_view", "catering_manage", "catering_cashier", "catering_supervisor", "catering_orders_manage"]}>
                <CateringPOSPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/catering">
            {() => (
              <Guard me={me} anyPerm={["catering_view", "catering_manage", "catering_kitchen", "catering_delivery", "catering_cashier", "catering_supervisor", "catering_warehouse"]}>
                <CateringCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/customer-hub">
            {() => (
              <Guard me={me} perm="customers">
                <CustomerHubPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance/request">
            {() => (
              <Guard me={me} perm="tasks">
                <FinancialRequestPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/expenses/new">
            {() => (
              <Guard me={me} perm="accounting">
                <ExpensesPage startNew />
              </Guard>
            )}
          </Route>
          <Route path="/admin/expenses/categories">
            {() => (
              <Guard me={me} perm="accounting">
                <ExpenseCategoriesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/expenses">
            {() => (
              <Guard me={me} perm="accounting">
                <ExpensesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance/expenses">
            {() => (
              <Guard me={me} perm="accounting">
                <ExpensesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/finance/reports">
            {() => (
              <Guard me={me} perm="accounting">
                <FinanceReportsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/daily-cash-reports">
            {() => <Redirect to="/admin/finance/daily-report" />}
          </Route>
          <Route path="/admin/daily-cash-reconciliation">
            {() => <Redirect to="/admin/finance/reconciliation" />}
          </Route>
          <Route path="/admin/coupons">
            {() => (
              <Guard me={me} perm="accounting">
                <CouponsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/gallery">
            {() => (
              <Guard me={me} perm="gallery">
                <GalleryPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/delivery">
            {() => (
              <Guard me={me} perm="delivery">
                <DeliveryPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/delivery-orders">
            {() => (
              <Guard me={me} perm="delivery">
                <DeliveryOrdersPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/system-health">
            {() => (
              <Guard me={me} perm="system_health">
                <SystemHealthPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/local-server">
            {() => (
              <Guard me={me} perm="backup">
                <LocalServerPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/photography-operations">
            {() => (
              <Guard me={me} perm="photography">
                <PhotographyOperationsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/photography-production">
            {() => (
              <Guard
                me={me}
                anyPerm={[
                  "photography",
                  "photography.portal.view",
                  "photography.status.update",
                  "photography.assignment.manage",
                  "photography.editing.manage",
                  "photography.reports.view",
                  "bookings",
                  "booking_edit",
                ]}
              >
                <PhotographyProductionPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/albums">
            {() => (
              <Guard me={me} anyPerm={["albums", "albums.manage", "albums.financials", "albums.deliver", "photography", "photography.portal.view", "photography.status.update", "photography.assignment.manage", "photography.reports.view", "photography.financials.view", "photography.delivery.confirm"]}>
                <AlbumsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/recycle-bin">
            {() => (
              <Guard me={me} perm="recycle_bin_view">
                <RecycleBinPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/document-scanner">
            {() => (
              <Guard me={me} perm="doc_scanner_view">
                <DocumentScannerPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/document-library">
            {() => (
              <Guard me={me} perm="doc_scanner_view_saved">
                <DocumentLibraryPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/customer-followups"><CustomerFollowupsPage /></Route>
          <Route path="/admin/ai-customer-service">
            {() => (
              <Guard me={me} anyPerm={["ai_cs.view", "ai_cs.reply", "ai_cs.manage"]}>
                <AiCustomerServicePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/customers">
            {() => (
              <Guard me={me} perm="customers">
                <CustomersPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/loyalty">
            {() => (
              <Guard me={me} perm="customers">
                <LoyaltyPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/crews">
            {() => (
              <Guard me={me} perm="staff">
                <CrewsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/staff">
            {() => (
              <Guard me={me} perm="staff.view">
                <StaffPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/suppliers">
            {() => (<Guard me={me} perm="accounting"><SuppliersPage /></Guard>)}
          </Route>
          <Route path="/admin/hr">
            {() => <Redirect to="/admin/hr/salaries" />}
          </Route>
          <Route path="/admin/hr/salaries">
            {() => (<Guard me={me} anyPerm={["hr", "payroll_view", "employee_salaries_view"]}><EmployeeSalariesPage /></Guard>)}
          </Route>
          <Route path="/admin/hr/salaries/simple">
            {() => (<Guard me={me} anyPerm={["hr", "payroll_view", "employee_salaries_view"]}><SimpleSalariesPage /></Guard>)}
          </Route>
          <Route path="/admin/employee-salaries">
            {() => <Redirect to="/admin/hr/salaries" />}
          </Route>
          <Route path="/admin/payroll-history">
            {() => <Redirect to="/admin/hr/salaries" />}
          </Route>
          <Route path="/admin/payroll/:payrollId">
            {() => <Redirect to="/admin/hr/salaries" />}
          </Route>
          <Route path="/admin/executive">
            {() => (<Guard me={me} perm="executive"><ExecutivePage /></Guard>)}
          </Route>
          <Route path="/admin/executive/ai-event-brain">
            {() => (<Guard me={me} anyPerm={["executive", "ai_dashboard_view"]}><EventBrainPage me={me} /></Guard>)}
          </Route>
          <Route path="/admin/employee-advances">
            {() => (
              <Guard me={me} perm="accounting">
                <EmployeeAdvancesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/activity-log">
            {() => (
              <Guard me={me} perm="staff">
                <ActivityLogPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/tasks">
            {() => (
              <Guard me={me} perm="tasks">
                <TasksPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/attendance">
            {() => (
              <Guard me={me} anyPerm={["tasks", "attendance_view", "attendance_manage", "attendance_approve", "attendance_reports"]}>
                <AttendancePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/approvals">
            {() => (
              <Guard me={me} anyPerm={["tasks", "approvals.view"]}>
                <ApprovalCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/documents">
            {() => (
              <Guard me={me} perm="orders">
                <DocumentCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/live-operations">
            {() => (
              <Guard me={me} perm="dashboard">
                <LiveOperationsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/smart-search">
            {() => (
              <Guard me={me} perm="dashboard">
                <SmartSearchPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/timelines">
            {() => (
              <Guard me={me} perm="dashboard">
                <TimelinesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/messages">
            {() => (
              <Guard me={me} perm="customers">
                <MessagesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/customer-activity">
            {() => (
              <Guard me={me} perm="customers">
                <CustomerActivityPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/accounting">
            {() => (
              <Guard me={me} perm="accounting">
                <AccountingPage me={me} />
              </Guard>
            )}
          </Route>
          <Route path="/admin/business-analytics">
            {() => (
              <Guard me={me} perm="accounting">
                <BusinessAnalyticsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/warehouses">
            {() => (
              <Guard me={me} anyPerm={["warehouses_view", "warehouses_manage", "warehouse_stock_manage", "warehouse_transfer", "warehouse_reports", "products"]}>
                <WarehousesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/warehouse-transfers">
            {() => (
              <Guard me={me} perm="products">
                <WarehouseTransfersPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/assets/new">
            {() => (
              <Guard me={me} perm="products">
                <AssetNewPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/assets/depreciation-categories">
            {() => (
              <Guard me={me} anyPerm={["products", "depreciation_categories_view"]}>
                <DepreciationCategoriesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/assets/sales">
            {() => (
              <Guard me={me} perm="asset.view_sales">
                <AssetSalesPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/assets/custody-groups">
            {() => (
              <Guard me={me} anyPerm={["products", "custody_groups_view"]}>
                <CustodyGroupsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/assets/depreciation">
            {() => (
              <Guard me={me} anyPerm={["products", "depreciation_view"]}>
                <DepreciationPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/asset-gate">
            {() => (
              <Guard me={me} perm="products">
                <AssetGatePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/asset-reports">
            {() => (
              <Guard me={me} perm="products">
                <AssetReportsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/assets">
            {() => (
              <Guard me={me} perm="products">
                <AssetsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/penalties-report">
            {() => (
              <Guard me={me} perm="booking_penalty_view">
                <PenaltiesReportPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/preparation">
            {() => (
              <Guard me={me} perm="preparation_view">
                <PreparationPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/asset-movements">
            {() => (
              <Guard me={me} perm="products">
                <AssetMovementsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/maintenance-scheduler">
            {() => (
              <Guard me={me} perm="products">
                <MaintenanceSchedulerPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/purchase-comparison">
            {() => (
              <Guard me={me} perm="accounting">
                <PurchaseComparisonPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/whatsapp">
            {() => (
              <Guard me={me} perm="whatsapp">
                <WhatsappPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/backup">
            {() => (
              <Guard me={me} perm="backup">
                <BackupPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/disaster-recovery">
            {() => (
              <Guard me={me} perm="backup">
                <DisasterRecoveryPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/invoice-designer">
            {() => (
              <Guard me={me} perm="settings">
                <InvoiceDesignerPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/report-designer">
            {() => (
              <Guard me={me} perm="settings">
                <ReportDesignerPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/sync-center">
            {() => (
              <Guard me={me} perm="settings">
                <SyncCenterPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/settings/printer">
            {() => (
              <Guard me={me} perm="settings">
                <PrinterSettingsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/print-queue">
            {() => (
              <Guard me={me} perm="print.queue.view">
                <PrintQueuePage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/settings/telegram">
            {() => (
              <Guard me={me} perm="settings">
                <TelegramSettingsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/printer-settings">
            {() => (
              <Guard me={me} perm="settings">
                <PrinterSettingsPage />
              </Guard>
            )}
          </Route>
          <Route path="/admin/settings">
            {() => (
              <Guard me={me} perm="settings">
                <SettingsPage />
              </Guard>
            )}
          </Route>
          <Route>{() => <NoPermission />}</Route>
        </Switch>
      </Suspense>
    </AdminLayout>
  );
}
