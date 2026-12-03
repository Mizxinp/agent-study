"use client";

import {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
  type ComponentProps, type ReactNode,
} from 'react';

const Disclosure = createContext({ open: false, onOpenChange: (_open: boolean) => {} });

export function Collapsible({ open = false, onOpenChange = () => {}, ...props }: ComponentProps<'div'> & {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  return (
    <Disclosure.Provider value={{ open, onOpenChange }}>
      <div {...props} data-state={open ? 'open' : 'closed'} />
    </Disclosure.Provider>
  );
}

export function CollapsibleTrigger(props: ComponentProps<'button'>) {
  const { open, onOpenChange } = useContext(Disclosure);
  return <button type="button" {...props} aria-expanded={open} onClick={() => onOpenChange(!open)} />;
}

export function CollapsibleContent(props: ComponentProps<'div'>) {
  return <div {...props} hidden={!useContext(Disclosure).open} />;
}

export function Shimmer({ children }: { children: ReactNode; duration: number }) {
  return <span>{children}</span>;
}

export function cn(...classes: (string | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}

// Match the upstream controllable-state semantics used by Reasoning. Keep the
// setter stable across uncontrolled value changes so effects retain their timing.
export function useControllableState<T>({ prop, defaultProp, onChange }: {
  prop?: T;
  defaultProp: T;
  onChange?: (value: T) => void;
}) {
  const [internal, setInternal] = useState(defaultProp);
  const callback = useRef(onChange);
  const previous = useRef(internal);
  useLayoutEffect(() => { callback.current = onChange; }, [onChange]);
  useEffect(() => {
    if (!Object.is(previous.current, internal)) callback.current?.(internal);
    previous.current = internal;
  }, [internal]);
  const setValue = useCallback((value: T) => {
    if (prop === undefined) setInternal(value);
    else if (!Object.is(prop, value)) callback.current?.(value);
  }, [prop]);
  return [prop === undefined ? internal : prop, setValue] as const;
}
