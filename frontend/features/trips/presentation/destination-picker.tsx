"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Loader2, MapPin } from "lucide-react";

import type { LocationSuggestion } from "@/features/trips/infrastructure/location-search-api";
import {
  bffLookupLocation,
  bffSuggestLocations,
} from "@/features/trips/infrastructure/location-search-api";
import { Input } from "@/shared/ui/input";

export type DestinationPickerValue = {
  destination: string;
  destination_provider: "here";
  destination_provider_id: string;
  destination_lat: number | null;
  destination_lng: number | null;
  destination_country_code: string;
};

type Props = {
  id?: string;
  initialValue?: string;
  /**
   * Called with structured data when the user selects from the dropdown.
   * Called with null when the user modifies the input after a committed selection.
   */
  onChange: (value: DestinationPickerValue | null) => void;
  /**
   * Called on every keystroke with the raw input text.
   * Useful for parent forms that need the text even without a committed selection.
   */
  onRawInputChange?: (text: string) => void;
  /**
   * True while the details of a selected suggestion are loading. Searching for
   * suggestions never counts, and typing over the selection ends it.
   */
  onSelectionPendingChange?: (pending: boolean) => void;
  required?: boolean;
  errorId?: string;
};

export function DestinationPicker({
  id,
  initialValue = "",
  onChange,
  onRawInputChange,
  onSelectionPendingChange,
  required,
  errorId,
}: Props) {
  const [inputValue, setInputValue] = useState(initialValue);
  const [suggestions, setSuggestions] = useState<LocationSuggestion[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const isOpen = showSuggestions && suggestions.length > 0;
  const [activeIndex, setActiveIndex] = useState(-1);
  const [detailsUnavailable, setDetailsUnavailable] = useState(false);
  const noticeId = useId();
  // True when the current value should not trigger suggestions until the user edits it.
  const [isCommitted, setIsCommitted] = useState(() => initialValue.trim().length > 0);

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const lastRequestedQueryRef = useRef("");
  const lookupAbortRef = useRef<AbortController | null>(null);
  const lookupRequestIdRef = useRef(0);
  const requestIdRef = useRef(0);
  const suggestAbortRef = useRef<AbortController | null>(null);

  // Close dropdown on click outside
  useEffect(() => {
    function handlePointerDown(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setShowSuggestions(false);
        setActiveIndex(-1);
      }
    }
    document.addEventListener("mousedown", handlePointerDown);
    return () => document.removeEventListener("mousedown", handlePointerDown);
  }, []);

  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
      lookupAbortRef.current?.abort();
      suggestAbortRef.current?.abort();
    };
  }, []);

  // Debounced suggest call
  useEffect(() => {
    const normalizedQuery = inputValue.trim();

    if (isCommitted) return;

    if (debounceRef.current) clearTimeout(debounceRef.current);
    suggestAbortRef.current?.abort();

    if (normalizedQuery.length < 2) {
      lastRequestedQueryRef.current = "";
      setSuggestions([]);
      setShowSuggestions(false);
      setIsLoading(false);
      setActiveIndex(-1);
      return;
    }

    if (normalizedQuery === lastRequestedQueryRef.current) {
      setActiveIndex(-1);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      const controller = new AbortController();
      suggestAbortRef.current = controller;
      const requestId = requestIdRef.current + 1;
      requestIdRef.current = requestId;

      setIsLoading(true);

      try {
        const results = await bffSuggestLocations(normalizedQuery, controller.signal);
        if (controller.signal.aborted || requestId !== requestIdRef.current) {
          return;
        }

        lastRequestedQueryRef.current = normalizedQuery;
        setSuggestions(results);
        setActiveIndex(-1);
      } catch {
        if (controller.signal.aborted || requestId !== requestIdRef.current) {
          return;
        }

        lastRequestedQueryRef.current = normalizedQuery;
        setSuggestions([]);
        setShowSuggestions(false);
        setActiveIndex(-1);
      } finally {
        if (suggestAbortRef.current === controller) {
          suggestAbortRef.current = null;
        }

        if (requestId === requestIdRef.current) {
          setIsLoading(false);
        }
      }
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [inputValue, isCommitted]);

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const text = e.target.value;
      if (text.trim() !== lastRequestedQueryRef.current) {
        lastRequestedQueryRef.current = "";
        setSuggestions([]);
      }
      setShowSuggestions(true);
      setActiveIndex(-1);
      lookupAbortRef.current?.abort();
      lookupAbortRef.current = null;
      lookupRequestIdRef.current += 1;
      setIsLoading(false);
      onSelectionPendingChange?.(false);
      setDetailsUnavailable(false);
      setInputValue(text);
      onRawInputChange?.(text);
      if (isCommitted) {
        setIsCommitted(false);
        onChange(null);
      }
    },
    [isCommitted, onChange, onRawInputChange, onSelectionPendingChange],
  );

  const handleSelect = useCallback(
    async (suggestion: LocationSuggestion) => {
      const displayName = suggestion.subtitle
        ? `${suggestion.title}, ${suggestion.subtitle}`
        : suggestion.title;

      setInputValue(displayName);
      onRawInputChange?.(displayName);
      setIsCommitted(true);
      setShowSuggestions(false);
      setSuggestions([]);
      suggestAbortRef.current?.abort();
      lookupAbortRef.current?.abort();
      lastRequestedQueryRef.current = "";
      const controller = new AbortController();
      lookupAbortRef.current = controller;
      const lookupRequestId = lookupRequestIdRef.current + 1;
      lookupRequestIdRef.current = lookupRequestId;
      setIsLoading(true);
      onSelectionPendingChange?.(true);
      setDetailsUnavailable(false);

      try {
        const details = await bffLookupLocation(suggestion.provider_id, controller.signal);
        if (controller.signal.aborted || lookupRequestId !== lookupRequestIdRef.current) {
          return;
        }

        const resolvedDestination = details.destination || displayName;
        onChange({
          destination: resolvedDestination,
          destination_provider: details.destination_provider,
          destination_provider_id: details.destination_provider_id,
          destination_lat: details.destination_lat,
          destination_lng: details.destination_lng,
          destination_country_code: details.destination_country_code,
        });
        setInputValue(resolvedDestination);
        onRawInputChange?.(resolvedDestination);
      } catch {
        if (controller.signal.aborted || lookupRequestId !== lookupRequestIdRef.current) {
          return;
        }

        onChange({
          destination: displayName,
          destination_provider: "here",
          destination_provider_id: suggestion.provider_id,
          destination_lat: null,
          destination_lng: null,
          destination_country_code: "",
        });
        setDetailsUnavailable(true);
      } finally {
        if (lookupAbortRef.current === controller) {
          lookupAbortRef.current = null;
        }

        if (lookupRequestId === lookupRequestIdRef.current) {
          setIsLoading(false);
          onSelectionPendingChange?.(false);
        }
      }
    },
    [onChange, onRawInputChange, onSelectionPendingChange],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!isOpen && suggestions.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
        e.preventDefault();
        setShowSuggestions(true);
        setActiveIndex(e.key === "ArrowDown" ? 0 : suggestions.length - 1);
        return;
      }
      if (!isOpen) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => Math.min(i + 1, suggestions.length - 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, -1));
      } else if (e.key === "Enter" && activeIndex >= 0) {
        e.preventDefault();
        void handleSelect(suggestions[activeIndex]);
      } else if (e.key === "Escape") {
        setShowSuggestions(false);
        setActiveIndex(-1);
      }
    },
    [isOpen, activeIndex, suggestions, handleSelect],
  );

  return (
    <div ref={containerRef} className="relative">
      <div className="relative">
        <Input
          id={id}
          value={inputValue}
          onChange={handleInputChange}
          onBlur={() => {
            setShowSuggestions(false);
            setActiveIndex(-1);
          }}
          onKeyDown={handleKeyDown}
          placeholder="Đà Lạt, Tokyo, Paris..."
          required={required}
          aria-autocomplete="list"
          aria-expanded={isOpen}
          aria-invalid={errorId ? true : undefined}
          aria-describedby={errorId ?? (detailsUnavailable ? noticeId : undefined)}
          aria-controls={isOpen ? "destination-listbox" : undefined}
          aria-activedescendant={isOpen && activeIndex >= 0 ? `destination-option-${activeIndex}` : undefined}
          role="combobox"
          autoComplete="off"
          className="pr-8"
        />
        {isLoading ? (
          <Loader2 className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground pointer-events-none" />
        ) : (
          <MapPin className="absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground pointer-events-none" />
        )}
      </div>

      {isOpen && (
        <ul
          id="destination-listbox"
          role="listbox"
          className="absolute z-50 mt-1 w-full overflow-hidden rounded-md border border-border bg-popover shadow-md"
        >
          {suggestions.map((s, i) => (
            <li
              key={s.provider_id}
              id={`destination-option-${i}`}
              role="option"
              aria-selected={i === activeIndex}
              className={[
                "flex min-h-[44px] cursor-pointer items-start gap-2.5 px-3 py-2.5 text-sm transition-colors",
                i === activeIndex ? "bg-accent" : "hover:bg-accent",
              ].join(" ")}
              onMouseDown={(e) => {
                // Prevent input blur before the click registers
                e.preventDefault();
                void handleSelect(s);
              }}
            >
              <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <div>
                <span className="font-medium">{s.title}</span>
                {s.subtitle && (
                  <span className="block text-xs text-muted-foreground">{s.subtitle}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}

      {detailsUnavailable && (
        <p id={noticeId} className="mt-1.5 text-xs text-muted-foreground" aria-live="polite">
          Map position is unavailable. We kept the destination you chose.
        </p>
      )}
    </div>
  );
}
