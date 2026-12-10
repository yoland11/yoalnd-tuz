"use client";

import { Component, lazy, Suspense, useEffect, type ReactNode } from "react";
import { Switch, Route, Redirect, Router as WouterRouter } from "wouter";
import { QueryClientProvider } from "@tanstack/react-query";
import { queryClient } from "@/lib/query-client";
import { Toaster } from "@/components/ui/toaster";
import { Toaster as SonnerToaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/views/not-found";
import { Layout } from "@/components/layout/Layout";
import Home from "@/views/home";
import Services from "@/views/services/index";
import ServiceRequest from "@/views/services/id";
import Koshas from "@/views/koshas/index";
import KoshaDetails from "@/views/koshas/id";
import Store from "@/views/store/index";
import Cart from "@/views/cart";
import Login from "@/views/login";
import { registerServiceWorker } from "@/lib/pwa";
import { ThemeVariables } from "@/components/theme-variables";
import { DesktopRuntime } from "@/components/desktop-runtime";
import { PrintProvider } from "@/components/print/print-provider";

// Admin — lazy (large bundle, staff-only)
const Admin = lazy(() => import("@/views/admin/index"));
const Invoice = lazy(() => import("@/views/admin/invoice"));

// Kosha Staff Portal — lazy, separate restricted app (field crew)
const StaffPortal = lazy(() => import("@/views/staff/index"));
const UnifiedStaffPortal = lazy(() => import("@/views/staff/unified-portal"));
const AttendanceKioskPage = lazy(() => import("@/views/attendance-kiosk"));
const PhotographyStaffPortal = lazy(
  () => import("@/views/staff/photography/index"),
);
const TailorsStaffPortal = lazy(() => import("@/views/staff/tailors/index"));
const RepresentativePortal = lazy(() => import("@/views/representative/index"));
const RepresentativeLogin = lazy(() => import("@/views/representative/login"));
const WeddingOS = lazy(() => import("@/views/wedding-os"));
const BrideDashboard = lazy(() => import("@/views/bride-dashboard"));

// Customer routes — lazy (heavy components: ModelViewer, charts, tracking logic)
const ProductDetail = lazy(() => import("@/views/store/id"));
const Track = lazy(() => import("@/views/track"));
const KoshaTracking = lazy(() => import("@/views/kosha-tracking"));
const InvitePage = lazy(() => import("@/views/invite"));
const ClientGalleryPage = lazy(() => import("@/views/client-gallery"));
const Checkout = lazy(() => import("@/views/checkout"));
const Gallery = lazy(() => import("@/views/gallery"));
const Favorites = lazy(() => import("@/views/favorites"));
const CustomerPortal = lazy(() => import("@/views/customer-portal"));
const AccountKoshas = lazy(() => import("@/views/account-koshas"));
const GraduationConfigurator = lazy(() => import("@/views/graduation"));
const ResearchRequestPage = lazy(() => import("@/views/research"));
const ResearchTrackingPage = lazy(() =>
  import("@/views/research").then((module) => ({ default: module.ResearchTrackingPage })),
);
const FlowerDesigner = lazy(() => import("@/views/flower-designer"));
const GraduationTracking = lazy(() =>
  import("@/views/graduation").then((module) => ({
    default: module.GraduationTracking,
  })),
);

// Minimal spinner shown while lazy chunks load
const PageSpinner = () => (
  <div className="min-h-[50dvh] flex items-center justify-center" dir="rtl">
    <div className="h-7 w-7 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
  </div>
);

const AdminSpinner = () => (
  <div
    className="min-h-dvh bg-background flex items-center justify-center"
    dir="rtl"
  >
    <div className="h-8 w-8 rounded-full border-2 border-primary/30 border-t-primary animate-spin" />
  </div>
);

// Recovers from ChunkLoadError caused by stale cached HTML referencing new deploy chunks
class ChunkErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError(error: Error) {
    if (
      error.name === "ChunkLoadError" ||
      /loading chunk/i.test(error.message)
    ) {
      return { failed: true };
    }
    return null;
  }
  componentDidCatch(error: Error) {
    if (
      error.name === "ChunkLoadError" ||
      /loading chunk/i.test(error.message)
    ) {
      // Force a hard reload to fetch fresh chunks from the new deployment
      window.location.reload();
    }
  }
  render() {
    if (this.state.failed) return <PageSpinner />;
    return this.props.children;
  }
}

function Router() {
  return (
    <Switch>
      {/* Admin routes — lazy, outside Layout */}
      <Route path="/admin/invoice/:id">
        <Suspense fallback={<AdminSpinner />}>
          <Invoice />
        </Suspense>
      </Route>
      <Route path="/admin/reports/daily">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/reports/*">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/finance/*">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/expenses/*">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/koshas/*">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/kosha-bookings/*">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/kosha-bookings">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin/*">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>
      <Route path="/admin">
        <Suspense fallback={<AdminSpinner />}>
          <Admin />
        </Suspense>
      </Route>

      {/* Kosha Staff Portal — lazy, outside Layout */}
      <Route path="/staff/photography/*">
        <Suspense fallback={<AdminSpinner />}>
          <PhotographyStaffPortal />
        </Suspense>
      </Route>
      <Route path="/staff/photography">
        <Suspense fallback={<AdminSpinner />}>
          <PhotographyStaffPortal />
        </Suspense>
      </Route>

      <Route path="/staff/koshas/*">
        <Suspense fallback={<AdminSpinner />}>
          <StaffPortal />
        </Suspense>
      </Route>
      <Route path="/staff/koshas">
        <Suspense fallback={<AdminSpinner />}>
          <StaffPortal />
        </Suspense>
      </Route>
      {/* One "راتبي" for every staff portal: the unified staff portal's salary
          tab. Older links to /staff/salary keep working through this redirect. */}
      <Route path="/staff/salary">
        <Redirect to="/staff?tab=salary" />
      </Route>
      <Route path="/staff/tailors/*">
        <Suspense fallback={<AdminSpinner />}>
          <TailorsStaffPortal />
        </Suspense>
      </Route>
      <Route path="/staff/tailors">
        <Suspense fallback={<AdminSpinner />}>
          <TailorsStaffPortal />
        </Suspense>
      </Route>
      <Route path="/staff/login">
        <Suspense fallback={<AdminSpinner />}>
          <UnifiedStaffPortal />
        </Suspense>
      </Route>
      <Route path="/staff">
        <Suspense fallback={<AdminSpinner />}>
          <UnifiedStaffPortal />
        </Suspense>
      </Route>

      <Route path="/representative/login">
        <Suspense fallback={<AdminSpinner />}>
          <RepresentativeLogin />
        </Suspense>
      </Route>
      <Route path="/representative/*">
        <Suspense fallback={<AdminSpinner />}>
          <RepresentativePortal />
        </Suspense>
      </Route>
      <Route path="/representative">
        <Suspense fallback={<AdminSpinner />}>
          <RepresentativePortal />
        </Suspense>
      </Route>
      <Route path="/wedding">
        <Suspense fallback={<AdminSpinner />}>
          <WeddingOS />
        </Suspense>
      </Route>
      <Route path="/bride">
        <Suspense fallback={<AdminSpinner />}>
          <BrideDashboard />
        </Suspense>
      </Route>

      <Route path="/attendance-kiosk/:token">
        <Suspense fallback={<AdminSpinner />}>
          <AttendanceKioskPage />
        </Suspense>
      </Route>

      {/* Customer routes wrapped in Layout */}
      <Route path="*">
        <Layout>
          <ChunkErrorBoundary>
            <Switch>
              <Route path="/" component={Home} />
              <Route path="/services" component={Services} />
              <Route path="/services/:id" component={ServiceRequest} />
              <Route path="/koshas" component={Koshas} />
              <Route path="/koshas/:id" component={KoshaDetails} />
              <Route path="/graduation/track/:token">
                <Suspense fallback={<PageSpinner />}>
                  <GraduationTracking />
                </Suspense>
              </Route>
              <Route path="/graduation">
                <Suspense fallback={<PageSpinner />}>
                  <GraduationConfigurator />
                </Suspense>
              </Route>
              <Route path="/research/track/:token">
                <ResearchTrackingPage />
              </Route>
              <Route path="/research">
                <ResearchRequestPage />
              </Route>
              <Route path="/design">
                <Suspense fallback={<PageSpinner />}>
                  <FlowerDesigner />
                </Suspense>
              </Route>
              <Route path="/store" component={Store} />
              <Route
                path="/store/category/:categorySlug/:subcategorySlug"
                component={Store}
              />
              <Route path="/store/category/:categorySlug" component={Store} />
              <Route path="/store/:id">
                <Suspense fallback={<PageSpinner />}>
                  <ProductDetail />
                </Suspense>
              </Route>
              <Route path="/cart" component={Cart} />
              <Route path="/checkout">
                <Suspense fallback={<PageSpinner />}>
                  <Checkout />
                </Suspense>
              </Route>
              <Route path="/favorites">
                <Suspense fallback={<PageSpinner />}>
                  <Favorites />
                </Suspense>
              </Route>
              <Route path="/track/:token">
                <Suspense fallback={<PageSpinner />}>
                  <Track />
                </Suspense>
              </Route>
              <Route path="/track">
                <Suspense fallback={<PageSpinner />}>
                  <Track />
                </Suspense>
              </Route>
              <Route path="/kosha-tracking/:token">
                <Suspense fallback={<PageSpinner />}>
                  <KoshaTracking />
                </Suspense>
              </Route>
              <Route path="/invite/:slug">
                <Suspense fallback={<PageSpinner />}>
                  <InvitePage />
                </Suspense>
              </Route>
              {/* Client delivery gallery — distinct from the marketing /gallery page. */}
              <Route path="/gallery/:slug">
                <Suspense fallback={<PageSpinner />}>
                  <ClientGalleryPage />
                </Suspense>
              </Route>
              <Route path="/gallery">
                <Suspense fallback={<PageSpinner />}>
                  <Gallery />
                </Suspense>
              </Route>
              <Route path="/login" component={Login} />
              <Route path="/profile">
                <Suspense fallback={<PageSpinner />}>
                  <CustomerPortal />
                </Suspense>
              </Route>
              <Route path="/account/koshas">
                <Suspense fallback={<PageSpinner />}>
                  <AccountKoshas />
                </Suspense>
              </Route>
              <Route path="/account">
                <Suspense fallback={<PageSpinner />}>
                  <CustomerPortal />
                </Suspense>
              </Route>
              <Route component={NotFound} />
            </Switch>
          </ChunkErrorBoundary>
        </Layout>
      </Route>
    </Switch>
  );
}

function App() {
  useEffect(() => {
    // A service worker must never cache Turbopack's development chunks.  A stale
    // cached module makes the staff portal fail before it can render, which is
    // particularly harmful to field teams. Production keeps the existing PWA.
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;

    const register = () => {
      registerServiceWorker().catch(() => {
        /* SW registration is non-fatal */
      });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });

    return () => window.removeEventListener("load", register);
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ThemeVariables />
      <TooltipProvider>
        <PrintProvider>
          <DesktopRuntime />
          <WouterRouter>
            <Router />
          </WouterRouter>
          <Toaster />
          {/* Screens that call `toast` from "sonner" (customer statement, credit distribution, salaries,
              invoice, favorites, preparation) render here; without it their messages were silently dropped. */}
          <SonnerToaster position="bottom-right" dir="rtl" />
        </PrintProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
