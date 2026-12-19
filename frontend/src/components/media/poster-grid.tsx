import {
  defaultRangeExtractor,
  useVirtualizer,
  type Range,
  type Virtualizer,
} from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Key,
  type KeyboardEvent,
  type ReactNode,
} from "react";

import { EagerArtwork } from "@/components/media/artwork";
import { cardWidthRem, remToPx } from "@/components/media/row";
import {
  RovingContext,
  RovingIndexContext,
  prefersReducedMotion,
  stickyInset,
  useRovingFocus,
  withIndex,
} from "@/components/media/roving";
import { isIOS } from "@/lib/platform";
import { cn } from "@/lib/utils";

const columnGapPx = 16;
const rowGapPx = 28;
// How many rows from the end onEndReached fires: about a screen ahead.
const endRows = 3;
// A card's title and meta lines under the art, until rows are measured.
const captionPx = 48;

const px = (value: string) => Number.parseFloat(value) || 0;

// The dense grid (#132): its fixed column count from index.css
// (--poster-dense-columns: 3 on an iPhone upright, 6 on its side), with 8 pt
// gaps and a shorter caption. 0 where the variable isn't set (desktop, the
// iPad full screen, jsdom), which keeps the ordinary grid.
export function denseColumns(): number {
  if (typeof document === "undefined") return 0;
  const value = getComputedStyle(document.documentElement)
    .getPropertyValue("--poster-dense-columns")
    .trim();
  return Math.max(Math.floor(Number(value)) || 0, 0);
}
const dense = { columnGap: 8, rowGap: 14, caption: 34 };

// The page's scroll container: #content in the app shell, <main> on narrow
// windows. The title page's episode list scrolls with it too.
export function scrollParent(element: HTMLElement): HTMLElement {
  for (let node = element.parentElement; node; node = node.parentElement) {
    if (/auto|scroll|overlay/.test(getComputedStyle(node).overflowY)) return node;
  }
  return document.documentElement;
}

// A row's height is its tallest card's: cards without a meta line are shorter.
function measureRow(
  element: Element,
  _entry: ResizeObserverEntry | undefined,
  instance: Virtualizer<HTMLElement, Element>,
) {
  const row = element.getAttribute("data-index");
  let height = 0;
  for (const cell of element.parentElement?.querySelectorAll<HTMLElement>(
    `:scope > [data-index="${row}"]`,
  ) ?? []) {
    height = Math.max(height, cell.offsetHeight);
  }
  // Nothing laid out (jsdom, a hidden page): keep the estimate.
  return height || instance.options.estimateSize(Number(row));
}

// Posters filling the page's width (browse, search, library), scrolled with
// the page. Virtualized by row: only the rows near the viewport are mounted.
// Columns are as many --container-poster widths as fit, then stretched to
// fill. One Tab stop; the arrow keys, Home and End move between cards.
// `onEndReached` asks for more when the last rows come near (infinite
// scroll, #43), and again whenever items arrive and the end is still near.
export function PosterGrid<T>({
  items,
  getKey,
  renderItem,
  onEndReached,
  label,
  className,
  isSelected,
  dense: wantDense = false,
}: {
  items: readonly T[];
  getKey: (item: T, index: number) => Key;
  renderItem: (item: T, index: number) => ReactNode;
  onEndReached?: () => void;
  label?: string;
  className?: string;
  // Makes the grid a multi-select listbox, the cards its options: with it,
  // `aria-selected` tells which are chosen. Without it, a plain list.
  isSelected?: (item: T, index: number) => boolean;
  // Dense cards in a fixed number of columns where the page asks for them
  // (an iPhone, see denseColumns); elsewhere it changes nothing.
  dense?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState(() => ({
    columns: 1,
    cardWidth: remToPx(cardWidthRem("poster")),
    top: 0,
    dense: false,
  }));
  const { columns, cardWidth } = layout;
  const columnGap = layout.dense ? dense.columnGap : columnGapPx;
  const count = items.length;
  const rows = Math.ceil(count / columns);
  const [headerInset, setHeaderInset] = useState(0);
  // A smooth scrollIntoView stops short on long jumps: rows measured on the
  // way move the target. The virtualizer's own scroll retargets as they do.
  const { active, setActive, focusIndex } = useRovingFocus(list, count, (item, index) => {
    // A row scrolled up stops below the sticky header, not under it. The
    // virtualizer is told now for this scroll and, through state, for the
    // retargeting a smooth scroll does on later renders.
    const inset = stickyInset(item) + 8;
    setHeaderInset(inset);
    virtualizer.setOptions({ ...virtualizer.options, scrollPaddingStart: inset });
    virtualizer.scrollToIndex(Math.floor(index / columns), {
      align: "auto",
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  });

  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return undefined;
    const scroller = scrollParent(element);
    setScrollElement(scroller);
    const update = () => {
      const style = getComputedStyle(element);
      const width = element.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
      const poster = remToPx(cardWidthRem("poster"));
      const fixed = wantDense ? denseColumns() : 0;
      const gap = fixed ? dense.columnGap : columnGapPx;
      const fit = fixed || Math.max(Math.floor((width + gap) / (poster + gap)), 1);
      const next = {
        dense: fixed > 0,
        columns: fit,
        cardWidth: width > 0 ? (width - gap * (fit - 1)) / fit : poster,
        top:
          element.getBoundingClientRect().top -
          scroller.getBoundingClientRect().top +
          scroller.scrollTop,
      };
      setLayout((prev) =>
        prev.dense === next.dense &&
        prev.columns === next.columns &&
        prev.cardWidth === next.cardWidth &&
        prev.top === next.top
          ? prev
          : next,
      );
    };
    update();
    // jsdom has no ResizeObserver.
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    // Turning the phone changes the column count, not only the width.
    if (wantDense) observer.observe(document.documentElement);
    // Content above the grid moving it down, too.
    if (scroller.firstElementChild) observer.observe(scroller.firstElementChild);
    return () => observer.disconnect();
  }, [wantDense]);

  const activeRow = Math.floor(active / columns);
  // No React Compiler in this app: nothing here is memoized behind its back.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows,
    getScrollElement: () => scrollElement,
    estimateSize: () => cardWidth * 1.5 + (layout.dense ? dense.caption : captionPx),
    measureElement: measureRow,
    gap: layout.dense ? dense.rowGap : rowGapPx,
    scrollMargin: layout.top,
    scrollPaddingStart: headerInset,
    // Rows past each edge, so the next ones are in and their art loaded
    // (EagerArtwork) before they scroll into view. Fewer on iOS to lower
    // decoded image memory.
    overscan: isIOS() ? 1 : 3,
    initialRect: { width: 0, height: window.innerHeight },
    rangeExtractor: useCallback(
      (range: Range) => withIndex(defaultRangeExtractor(range), activeRow),
      [activeRow],
    ),
  });

  const lastMounted = virtualizer.getVirtualItems().at(-1)?.index;
  const nearEnd = lastMounted !== undefined && lastMounted >= rows - 1 - endRows;
  useEffect(() => {
    if (nearEnd) onEndReached?.();
  }, [nearEnd, count, onEndReached]);

  const roving = useMemo(() => {
    const last = count - 1;
    const lastRow = Math.floor(last / columns);
    const moves: Record<string, (index: number) => number> = {
      ArrowRight: (index) => Math.min(index + 1, last),
      ArrowLeft: (index) => Math.max(index - 1, 0),
      // Down from the row above a short last row lands on its last card.
      ArrowDown: (index) =>
        Math.floor(index / columns) < lastRow ? Math.min(index + columns, last) : index,
      ArrowUp: (index) => (index >= columns ? index - columns : index),
      Home: () => 0,
      End: () => last,
    };
    return {
      active,
      setActive,
      onItemKeyDown: (index: number, event: KeyboardEvent<HTMLElement>) => {
        const move = moves[event.key];
        if (!move) return;
        event.preventDefault();
        focusIndex(move(index));
      },
    };
  }, [active, columns, count, focusIndex, setActive]);

  const margin = virtualizer.options.scrollMargin;
  return (
    <RovingContext.Provider value={roving}>
      <EagerArtwork value>
        <ul
          ref={list}
          aria-label={label}
          role={isSelected ? "listbox" : undefined}
          aria-multiselectable={isSelected ? true : undefined}
          data-slot="poster-grid"
          data-dense={layout.dense || undefined}
          className={cn("relative px-page", className)}
          style={
            {
              height: virtualizer.getTotalSize(),
              // Cards take the column's width.
              "--container-poster": `${cardWidth}px`,
            } as CSSProperties
          }
        >
          {virtualizer.getVirtualItems().flatMap((row) =>
            Array.from({ length: Math.min(columns, count - row.index * columns) }, (_, column) => {
              const index = row.index * columns + column;
              const item = items[index]!;
              return (
                <li
                  key={getKey(item, index)}
                  // One cell per row is observed; measureRow reads them all.
                  ref={column === 0 ? virtualizer.measureElement : undefined}
                  data-index={row.index}
                  data-item={index}
                  role={isSelected ? "option" : undefined}
                  aria-selected={isSelected ? isSelected(item, index) : undefined}
                  className="absolute top-0"
                  style={{
                    insetInlineStart: `calc(var(--spacing-page) + ${column * (cardWidth + columnGap)}px)`,
                    transform: `translateY(${row.start - margin}px)`,
                  }}
                >
                  <RovingIndexContext.Provider value={index}>
                    {renderItem(item, index)}
                  </RovingIndexContext.Provider>
                </li>
              );
            }),
          )}
        </ul>
      </EagerArtwork>
    </RovingContext.Provider>
  );
}
