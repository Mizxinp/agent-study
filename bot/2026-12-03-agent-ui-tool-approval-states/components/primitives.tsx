import type { ComponentProps } from 'react';

export const cn = (...classes: (string | undefined)[]) => classes.filter(Boolean).join(' ');
export const Badge = ({ variant, ...props }: ComponentProps<'span'> & { variant: string }) =>
  <span data-variant={variant} {...props} />;
export const Collapsible = (props: ComponentProps<'details'>) => <details {...props} />;
export const CollapsibleTrigger = (props: ComponentProps<'summary'>) => <summary {...props} />;
export const CollapsibleContent = (props: ComponentProps<'div'>) => <div {...props} />;
export const Alert = (props: ComponentProps<'div'>) => <div {...props} />;
export const AlertDescription = (props: ComponentProps<'div'>) => <div {...props} />;
export const Button = (props: ComponentProps<'button'>) => <button {...props} />;
export const CodeBlock = ({ code, language }: { code?: string; language: string }) =>
  <pre><code data-language={language}>{code}</code></pre>;

type IconProps = ComponentProps<'span'>;
export const CheckCircleIcon = (props: IconProps) => <span aria-hidden {...props}>✓ </span>;
export const ChevronDownIcon = (_props: IconProps) => null; // Native summary supplies its own disclosure marker.
export const CircleIcon = (props: IconProps) => <span aria-hidden {...props}>○ </span>;
export const ClockIcon = (props: IconProps) => <span aria-hidden {...props}>◷ </span>;
export const WrenchIcon = (props: IconProps) => <span aria-hidden {...props}>⚙ </span>;
export const XCircleIcon = (props: IconProps) => <span aria-hidden {...props}>× </span>;
