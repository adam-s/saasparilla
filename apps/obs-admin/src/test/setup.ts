// jsdom lacks the browser APIs shadcn primitives and our panels assume.
import "@testing-library/jest-dom/vitest"
import { cleanup } from "@testing-library/react"
import { afterEach, vi } from "vitest"

afterEach(() => cleanup())

if (!window.matchMedia)
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia

// jsdom has no layout, so a no-op ResizeObserver would leave anything that
// measures itself (the virtualized timeline) permanently at zero height. This
// stub reports one plausible size when observation starts.
if (!window.ResizeObserver)
  window.ResizeObserver = class {
    private readonly callback: ResizeObserverCallback
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback
    }
    observe(target: Element) {
      const rect = { width: 800, height: 600, top: 0, left: 0, bottom: 600, right: 800, x: 0, y: 0 }
      this.callback(
        [{ target, contentRect: rect } as unknown as ResizeObserverEntry],
        this as unknown as ResizeObserver
      )
    }
    unobserve() {}
    disconnect() {}
  }

if (!window.IntersectionObserver)
  window.IntersectionObserver = class {
    readonly root = null
    readonly rootMargin = ""
    readonly thresholds: number[] = []
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords(): IntersectionObserverEntry[] {
      return []
    }
  } as unknown as typeof window.IntersectionObserver

if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = vi.fn()

// Every element in jsdom measures 0×0. TanStack Virtual asks the scroll
// container for its rect and would window nothing at all, so give the whole
// document one plausible viewport-sized box.
const RECT = { width: 800, height: 600, top: 0, left: 0, bottom: 600, right: 800, x: 0, y: 0 }
HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
  return { ...RECT, toJSON: () => RECT } as DOMRect
}

// Radix's Select drives its listbox with pointer capture, which jsdom omits.
if (!Element.prototype.hasPointerCapture) {
  Element.prototype.hasPointerCapture = () => false
  Element.prototype.setPointerCapture = () => {}
  Element.prototype.releasePointerCapture = () => {}
}
