import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";

const refreshLabel = "إعادة تحميل الصفحة";

export function PageRefreshButton() {
  return (
    <Button
      type="button"
      variant="ghost"
      size="flush"
      className="h-10 w-10 shrink-0 rounded-lg border border-border/40 bg-card text-primary hover:border-primary/50 hover:text-primary"
      aria-label={refreshLabel}
      title={refreshLabel}
      onClick={() => window.location.reload()}
    >
      <RefreshCw className="h-4 w-4" aria-hidden="true" />
    </Button>
  );
}
