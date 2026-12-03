import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Loader2, Plus, Search, X } from "lucide-react";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export interface SearchableOption {
  id: string;
  name: string;
  [key: string]: unknown;
}

export interface SearchableSelectProps<T = SearchableOption> {
  id?: string | undefined;
  ariaLabel?: string | undefined;
  value: string;
  onChange: (value: string, option?: T) => void;
  options?: T[] | undefined;
  fetchOptions?: ((query: string, signal?: AbortSignal) => Promise<T[]>) | undefined;
  fetchById?: ((id: string) => Promise<T | null>) | undefined;
  queryKey?: readonly unknown[] | undefined;
  getOptionValue?: ((opt: T) => string) | undefined;
  getOptionLabel?: ((opt: T) => string) | undefined;
  renderOption?: ((opt: T, isSelected: boolean, isHighlighted: boolean) => React.ReactNode) | undefined;
  filterOption?: ((opt: T, query: string) => boolean) | undefined;
  placeholder?: string | undefined;
  searchPlaceholder?: string | undefined;
  selectedLabel?: string | undefined;
  emptyText?: string | undefined;
  disabled?: boolean | undefined;
  clearable?: boolean | undefined;
  onAddNew?: (() => void) | undefined;
  addNewLabel?: string | undefined;
  panelClassName?: string | undefined;
  className?: string | undefined;
}

function defaultGetValue<T>(opt: T): string {
  return String((opt as Record<string, unknown>)["id"] ?? "");
}

function defaultGetLabel<T>(opt: T): string {
  const o = opt as Record<string, unknown>;
  return String(o["name"] ?? o["label"] ?? o["title"] ?? o["id"] ?? "");
}

function defaultFilter<T>(opt: T, query: string, getLabel: (o: T) => string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (getLabel(opt).toLowerCase().includes(q)) return true;
  const o = opt as Record<string, unknown>;
  for (const k of ["sku", "code", "tin", "registered_name", "description", "barcode", "phone", "branch_code"]) {
    const v = o[k];
    if (typeof v === "string" && v.toLowerCase().includes(q)) return true;
  }
  return false;
}

function SearchableSelectInner<T>({
  id,
  ariaLabel,
  value,
  onChange,
  options: staticOptions,
  fetchOptions,
  fetchById,
  queryKey,
  getOptionValue = defaultGetValue,
  getOptionLabel = defaultGetLabel,
  renderOption,
  filterOption,
  placeholder = "Select...",
  searchPlaceholder = "Type to search...",
  selectedLabel,
  emptyText = "No results",
  disabled = false,
  clearable = true,
  onAddNew,
  addNewLabel = "+ Add new",
  panelClassName,
  className,
}: SearchableSelectProps<T>) {
  const reactId = useId();
  const listboxId = `${id ?? reactId}-listbox`;
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [cachedSelected, setCachedSelected] = useState<T | null>(null);

  const triggerRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  // Debounce server search by 200ms
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 200);
    return () => clearTimeout(t);
  }, [search]);

  // Server-backed query (preloads first 50 when opened, caches 5 min)
  const serverQ = useQuery({
    queryKey: [...(queryKey ?? ["searchable-select", reactId]), debouncedSearch],
    enabled: open && !!fetchOptions,
    staleTime: 5 * 60 * 1000,
    queryFn: ({ signal }) => fetchOptions!(debouncedSearch, signal),
  });

  // Resolve selected option by ID if not in static/server list
  const allKnownOptions = useMemo(() => {
    return staticOptions ?? serverQ.data ?? [];
  }, [staticOptions, serverQ.data]);

  const foundInList = useMemo(() => {
    if (!value) return undefined;
    return allKnownOptions.find((o) => getOptionValue(o) === value);
  }, [allKnownOptions, value, getOptionValue]);

  useEffect(() => {
    if (foundInList) {
      setCachedSelected(foundInList);
    }
  }, [foundInList]);

  const byIdQ = useQuery({
    queryKey: [...(queryKey ?? ["searchable-select", reactId]), "by-id", value],
    enabled: !!value && !foundInList && !selectedLabel && !!fetchById && (!cachedSelected || getOptionValue(cachedSelected) !== value),
    staleTime: 5 * 60 * 1000,
    queryFn: () => fetchById!(value),
  });

  useEffect(() => {
    if (byIdQ.data) setCachedSelected(byIdQ.data);
  }, [byIdQ.data]);

  const displayLabel = useMemo(() => {
    if (!value) return "";
    if (foundInList) return getOptionLabel(foundInList);
    if (cachedSelected && getOptionValue(cachedSelected) === value) return getOptionLabel(cachedSelected);
    if (selectedLabel) return selectedLabel;
    return "";
  }, [value, foundInList, cachedSelected, selectedLabel, getOptionLabel, getOptionValue]);

  // Filtered options (for static lists or instant client feedback while server debounces)
  const filteredOptions = useMemo(() => {
    const base = staticOptions ?? serverQ.data ?? [];
    if (fetchOptions) {
      // Also filter locally for instant feedback between debounce ticks
      if (!search.trim()) return base.slice(0, 50);
      return base.filter((opt) =>
        filterOption ? filterOption(opt, search) : defaultFilter(opt, search, getOptionLabel),
      ).slice(0, 50);
    }
    return base
      .filter((opt) =>
        filterOption ? filterOption(opt, search) : defaultFilter(opt, search, getOptionLabel),
      )
      .slice(0, 100);
  }, [staticOptions, serverQ.data, fetchOptions, search, filterOption, getOptionLabel]);

  // Auto-highlight first match whenever list or open state changes
  useEffect(() => {
    setActiveIndex(0);
  }, [open, debouncedSearch, filteredOptions.length]);

  // Focus input when opened
  useEffect(() => {
    if (open) {
      const t = requestAnimationFrame(() => {
        inputRef.current?.focus();
      });
      return () => cancelAnimationFrame(t);
    } else {
      setSearch("");
      setDebouncedSearch("");
      return undefined;
    }
  }, [open]);

  // Scroll active item into view
  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector(`[data-option-index="${activeIndex}"]`) as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, open]);

  const handleSelect = useCallback(
    (opt: T) => {
      const val = getOptionValue(opt);
      setCachedSelected(opt);
      onChange(val, opt);
      setOpen(false);
    },
    [getOptionValue, onChange],
  );

  const handleTriggerKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      setSearch(e.key);
      setOpen(true);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setActiveIndex((i) => (i + 1) % filteredOptions.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (filteredOptions.length > 0) {
        setActiveIndex((i) => (i - 1 + filteredOptions.length) % filteredOptions.length);
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      const opt = filteredOptions[activeIndex];
      if (opt) {
        handleSelect(opt);
        triggerRef.current?.focus();
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    } else if (e.key === "Tab") {
      const opt = filteredOptions[activeIndex];
      if (opt) {
        handleSelect(opt);
      } else {
        setOpen(false);
      }
    }
  };

  const activeOptionId =
    open && filteredOptions[activeIndex] ? `${listboxId}-opt-${activeIndex}` : undefined;

  return (
    <Popover open={open} onOpenChange={(next) => !disabled && setOpen(next)}>
      <PopoverAnchor asChild>
        <div className="relative flex w-full items-center">
          <button
            ref={triggerRef}
            id={id}
            type="button"
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            aria-label={ariaLabel}
            disabled={disabled}
            onClick={() => !disabled && setOpen((o) => !o)}
            onKeyDown={handleTriggerKeyDown}
            className={cn(
              "flex h-9 w-full items-center justify-between gap-1.5 rounded-[6px] border border-input bg-background px-2.5 text-left text-sm transition-colors",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
              "disabled:cursor-not-allowed disabled:opacity-50",
              open && "border-primary ring-1 ring-primary",
              className,
            )}
          >
            <span className={cn("truncate", !displayLabel && "text-muted-foreground")}>
              {displayLabel || placeholder}
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {clearable && value && !disabled && (
                <span
                  role="button"
                  tabIndex={-1}
                  aria-label="Clear selection"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCachedSelected(null);
                    onChange("", undefined);
                  }}
                  className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </span>
              )}
              <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", open && "rotate-180")} />
            </span>
          </button>
        </div>
      </PopoverAnchor>
      <PopoverContent
        align="start"
        sideOffset={4}
        collisionPadding={8}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className={cn(
          "z-50 w-[var(--radix-popover-trigger-width)] min-w-[240px] max-w-[calc(100vw-1rem)] rounded-[6px] border bg-popover p-0 text-popover-foreground shadow-md",
          panelClassName,
        )}
      >
        <div className="flex items-center border-b px-2.5 py-1.5">
          <Search className="mr-2 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <input
            ref={inputRef}
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={handleInputKeyDown}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            className="h-7 w-full bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
          {serverQ.isFetching && <Loader2 className="ml-1.5 h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />}
        </div>
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          className="max-h-[280px] overflow-y-auto p-1"
        >
          {serverQ.isLoading && filteredOptions.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Loading...
            </div>
          ) : filteredOptions.length === 0 ? (
            <div className="py-5 text-center text-xs text-muted-foreground">{emptyText}</div>
          ) : (
            filteredOptions.map((opt, idx) => {
              const optVal = getOptionValue(opt);
              const isSelected = optVal === value;
              const isHighlighted = idx === activeIndex;
              return (
                <div
                  key={optVal || idx}
                  id={`${listboxId}-opt-${idx}`}
                  role="option"
                  aria-selected={isSelected}
                  data-option-index={idx}
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelect(opt);
                  }}
                  className={cn(
                    "flex cursor-pointer items-center justify-between rounded-[4px] px-2 py-1.5 text-sm select-none",
                    isHighlighted && "bg-accent text-accent-foreground",
                    isSelected && !isHighlighted && "bg-muted/60 font-medium",
                  )}
                >
                  {renderOption ? (
                    renderOption(opt, isSelected, isHighlighted)
                  ) : (
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="truncate">{getOptionLabel(opt)}</span>
                      {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
        {onAddNew && (
          <div className="border-t p-1">
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                setOpen(false);
                onAddNew();
              }}
              className="flex w-full items-center gap-1.5 rounded-[4px] px-2 py-1.5 text-xs font-medium text-primary hover:bg-accent"
            >
              <Plus className="h-3.5 w-3.5" />
              {addNewLabel.replace(/^\+\s*/, "")}
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

export const SearchableSelect = React.memo(SearchableSelectInner) as typeof SearchableSelectInner;
