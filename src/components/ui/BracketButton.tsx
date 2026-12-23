"use client";

import Link from "next/link";
import type { ReactNode } from "react";

interface BracketButtonBaseProps {
  children: ReactNode;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md";
  className?: string;
  disabled?: boolean;
  title?: string;
}

type BracketButtonProps =
  | (BracketButtonBaseProps & {
      href: string;
      onClick?: () => void;
      type?: never;
    })
  | (BracketButtonBaseProps & {
      href?: never;
      onClick?: () => void;
      type?: "button" | "submit" | "reset";
    });

function CornerBrackets({ colorClass }: { colorClass: string }) {
  return (
    <>
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 left-0 h-2 w-2 border-t border-l transition-transform duration-200 group-hover:-translate-x-0.5 group-hover:-translate-y-0.5 ${colorClass}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute top-0 right-0 h-2 w-2 border-t border-r transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 ${colorClass}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute bottom-0 left-0 h-2 w-2 border-b border-l transition-transform duration-200 group-hover:-translate-x-0.5 group-hover:translate-y-0.5 ${colorClass}`}
      />
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute right-0 bottom-0 h-2 w-2 border-r border-b transition-transform duration-200 group-hover:translate-x-0.5 group-hover:translate-y-0.5 ${colorClass}`}
      />
    </>
  );
}

export function BracketButton(props: BracketButtonProps) {
  const {
    children,
    variant = "primary",
    size = "md",
    className = "",
    disabled = false,
    title,
  } = props;

  const sizeClass =
    size === "sm"
      ? "px-3.5 py-1.5 text-[11px] tracking-[0.04em]"
      : "px-5 py-2.5 text-[12px] tracking-[0.03em]";

  const variantClass =
    variant === "primary"
      ? "bg-[#D4F57A]/85 text-[#141812] hover:bg-[#D4F57A]"
      : variant === "secondary"
        ? "bg-[#F4F7F2]/80 text-[#141812] hover:bg-[#D4F57A]/50"
        : "bg-transparent text-[#3E473A] hover:text-[#141812]";

  const bracketColor =
    variant === "primary"
      ? "border-[#141812]"
      : variant === "secondary"
        ? "border-[#141812]/55 group-hover:border-[#141812]"
        : "border-[#141812]/30 group-hover:border-[#141812]/70";

  const sharedClass = `font-sage group relative inline-flex cursor-pointer items-center justify-center gap-2 font-medium whitespace-nowrap transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-45 ${sizeClass} ${variantClass} ${className}`;

  if (typeof props.href === "string") {
    return (
      <Link href={props.href} onClick={props.onClick} title={title} className={sharedClass}>
        <CornerBrackets colorClass={bracketColor} />
        {children}
      </Link>
    );
  }

  return (
    <button
      type={props.type ?? "button"}
      onClick={props.onClick}
      disabled={disabled}
      title={title}
      className={sharedClass}
    >
      <CornerBrackets colorClass={bracketColor} />
      {children}
    </button>
  );
}
