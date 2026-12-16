"use client";

import {
  Table as CuTable,
  TableBody as CuTableBody,
  TableCaption as CuTableCaption,
  TableCell as CuTableCell,
  TableFooter as CuTableFooter,
  TableHead as CuTableHead,
  TableHeader as CuTableHeader,
  TableRow as CuTableRow,
  type TableProps as CuTableProps,
} from "@ctrl-ui/react/ui/table";
import type React from "react";
import { cn } from "../../lib/utils.ts";

export type TableVariant = "default" | "card";

export type TableProps = Omit<CuTableProps, "variant"> & {
  variant?: TableVariant | undefined;
  render?: undefined;
};

export function Table({
  className,
  containerClassName,
  variant = "default",
  ...props
}: TableProps): React.ReactElement {
  return (
    <CuTable
      {...props}
      className={cn(
        variant === "card" && "border-separate border-spacing-0 text-sm",
        className,
      )}
      containerClassName={cn("relative w-full overflow-x-auto", containerClassName)}
    />
  );
}

export const TableHeader = CuTableHeader;
export const TableBody = CuTableBody;
export const TableFooter = CuTableFooter;
export const TableRow = CuTableRow;
export const TableHead = CuTableHead;
export const TableCell = CuTableCell;
export const TableCaption = CuTableCaption;
