import type { PageAppearance } from "../../types"

export function getCanvasSurfaceFilter(
  appearance: PageAppearance,
): string | undefined {
  if (appearance === "sepia") {
    return "sepia(0.18) brightness(0.97) contrast(0.98)"
  }
  if (appearance === "dark") {
    return "invert(0.88) hue-rotate(180deg) brightness(0.94) contrast(0.96)"
  }
  return undefined
}

export function getSurfaceBackdropClass(appearance: PageAppearance): string {
  if (appearance === "sepia") return "bg-[#F2E9D8]"
  if (appearance === "dark") return "bg-[#141518]"
  return "bg-white"
}
