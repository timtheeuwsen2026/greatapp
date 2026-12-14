import * as React from "react"
import * as ProgressPrimitive from "@radix-ui/react-progress"

import { cn } from "@/lib/utils"

/** 0 to 100; anything missing or not a number is 0, so an empty bar reads empty. */
export function progressPercent(value: number | null | undefined, max = 100): number {
  const number = Number(value)
  const top = Number(max) > 0 ? Number(max) : 100
  if (!Number.isFinite(number) || number <= 0) return 0
  return Math.min(100, (number / top) * 100)
}

/**
 * The track is a neutral grey (Tim, 14 Dec: "0 / 3 is shown completely full").
 * It used to be bg-secondary, which is the brand purple here, so an empty bar
 * looked full. The filled part is sized from the value itself rather than slid
 * in from the left, so 0 is no bar at all however the browser clips.
 */
const Progress = React.forwardRef<
  React.ElementRef<typeof ProgressPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>
>(({ className, value, max, ...props }, ref) => {
  const percent = progressPercent(value, max ?? 100)
  return (
    <ProgressPrimitive.Root
      ref={ref}
      className={cn(
        "relative h-4 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700",
        className
      )}
      {...props}
      value={percent}
      max={100}
    >
      <ProgressPrimitive.Indicator
        className="h-full bg-primary transition-all"
        style={{ width: `${percent}%` }}
        data-percent={percent}
      />
    </ProgressPrimitive.Root>
  )
})
Progress.displayName = ProgressPrimitive.Root.displayName

export { Progress }
