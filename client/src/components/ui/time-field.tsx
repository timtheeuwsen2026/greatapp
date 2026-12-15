import * as React from "react"

import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

/**
 * A time input that shows nothing but "--:--" while it is empty (Tim, 15 Dec).
 *
 * Safari on iPhone, and so the app's WebView, paints an empty
 * <input type="time"> with the current clock ("00:22" at 00:22). That looks
 * like a time somebody chose. While the value is empty a plain "--:--" is laid
 * over the native text; it steps aside as soon as the field is focused, so
 * typing on a keyboard still shows the digits, and it never takes a tap (the
 * picker opens as before).
 */
const TimeField = React.forwardRef<
  HTMLInputElement,
  Omit<React.ComponentProps<typeof Input>, "type"> & { maskClassName?: string }
>(({ className, maskClassName, value, ...props }, ref) => {
  const text = value === undefined || value === null ? "" : String(value)
  return (
    <div className="relative">
      <Input ref={ref} type="time" value={text} className={cn("peer", className)} {...props} />
      {text === "" && (
        <span
          aria-hidden="true"
          data-testid="time-field-empty"
          className={cn(
            "pointer-events-none absolute inset-px flex items-center bg-background px-3 text-base text-muted-foreground peer-focus:hidden md:text-sm",
            maskClassName ?? "rounded-md",
          )}
        >
          --:--
        </span>
      )}
    </div>
  )
})
TimeField.displayName = "TimeField"

export { TimeField }
