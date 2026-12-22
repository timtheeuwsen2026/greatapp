import { useAdminCity } from "@/hooks/useAdminCity";
import { ALL_CITIES } from "@shared/cities";

/**
 * How many rows the city switch leaves out of this list (Tim, 21 Dec: the
 * Ubud venues "cannot be found in the Venue section"). One tap shows them.
 */
export function AdminCityHiddenNote({ hidden, one, many }: { hidden: number | undefined; one: string; many: string }) {
  const adminCity = useAdminCity();
  if (!adminCity.param || !hidden) return null;
  return (
    <p className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="admin-city-hidden">
      {hidden} more {hidden === 1 ? one : many} outside {adminCity.param}.{" "}
      <button type="button" className="font-semibold underline" onClick={() => adminCity.setCity(ALL_CITIES)} data-testid="admin-show-all-cities">
        Show all cities
      </button>
    </p>
  );
}
