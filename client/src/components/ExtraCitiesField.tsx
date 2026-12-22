import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { LIVE_CITIES, inCity } from "@shared/cities";

/**
 * "Also show me in" (Tim, point 124): a community shows in its home city, and
 * in the other live cities it ticks here. Nothing is ticked by default.
 */
export function ExtraCitiesField({
  homeCity,
  values,
  onChange,
  label = "Also show me in",
  help = "Optional. You show in your own city by default. Tick another city if you also host there.",
}: {
  homeCity: string | null | undefined;
  values: string[];
  onChange: (cities: string[]) => void;
  label?: string;
  help?: string;
}) {
  const options = LIVE_CITIES.filter((live) => !inCity(homeCity, live.name));
  if (!homeCity || !options.length) return null;
  return (
    <fieldset className="space-y-2 pt-2" data-testid="extra-cities">
      <legend className="text-sm font-medium">{label}</legend>
      <p className="text-sm text-muted-foreground">{help}</p>
      <div className="flex flex-wrap gap-4">
        {options.map((live) => {
          const checked = values.some((city) => inCity(city, live.name));
          return (
            <div key={live.slug} className="flex items-center gap-2">
              <Checkbox
                id={`extra-city-${live.slug}`}
                checked={checked}
                onCheckedChange={(next) => {
                  const others = values.filter((city) => !inCity(city, live.name));
                  onChange(next === true ? [...others, live.name] : others);
                }}
                data-testid={`extra-city-${live.slug}`}
              />
              <Label htmlFor={`extra-city-${live.slug}`} className="font-normal">{live.name}</Label>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}
