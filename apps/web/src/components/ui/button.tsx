import { cva } from "class-variance-authority";
import { twMerge } from "tailwind-merge";
import type { ComponentProps } from "react";
const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-lg bg-red-600 px-4 py-2 font-medium text-white hover:bg-red-700 focus-visible:ring-2 disabled:opacity-60 cursor-pointer",
);
export function Button({ className, ...props }: ComponentProps<"button">) {
  return <button className={twMerge(buttonVariants(), className)} {...props} />;
}
