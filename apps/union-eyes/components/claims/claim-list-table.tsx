/**
 * Claim List Table Component
 * 
 * Advanced table for displaying claims with:
 * - Sorting, filtering, pagination
 * - Status and priority badges
 * - Quick actions
 * - Row selection
 * - Export functionality
 * - Responsive design
 * 
 * @module components/claims/claim-list-table
 */

"use client";

import * as React from "react";
import Link from "next/link";
import { caseContinuationLabel,isFormalReferral,verifiedContinuationId } from "@/lib/cases/case-matter-state";
import { useLocale, useTranslations } from "next-intl";
import { ColumnDef, FilterFn } from "@tanstack/react-table";
import {
  MoreHorizontal,
  Eye,
  Edit,
  Trash,
  CheckCircle,
  Clock,
  User,
} from "lucide-react";
import { DataTableAdvanced, DataTableColumnHeader } from "@/components/ui/data-table-advanced";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useClaimLabels } from "@/components/claims/claim-labels";
import type { ClaimRow } from "@/components/claims/claim-row";

export type { ClaimRow };

export interface ClaimListTableProps {
  data: ClaimRow[];
  onView?: (claim: ClaimRow) => void;
  onEdit?: (claim: ClaimRow) => void;
  onDelete?: (claim: ClaimRow) => void;
  onStatusChange?: (claimId: string, status: string) => void;
  loading?: boolean;
}

const statusVariant = (status: string): "default" | "secondary" | "destructive" | "outline" => {
  if (status === "resolved") return "outline";
  if (status === "rejected") return "destructive";
  if (status === "closed") return "secondary";
  return "default";
};

const priorityColor: Record<string, string> = {
  low: "text-gray-700 bg-gray-100",
  medium: "text-blue-700 bg-blue-100",
  high: "text-orange-700 bg-orange-100",
  critical: "text-red-700 bg-red-100",
};

export function ClaimListTable({
  data,
  onView,
  onEdit,
  onDelete,
  onStatusChange,
  loading: _loading = false,
}: ClaimListTableProps) {
  const { typeLabel, statusLabel, priorityLabel } = useClaimLabels();
  const locale = useLocale();
  const t = useTranslations('claims.table');
  const dateFormat = React.useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }), [locale]);
  const normalize = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase(locale);
  // The shared filter UI supplies text, while an external faceted caller may supply canonical values.
  const facetFilter: FilterFn<ClaimRow> = (row, id, value: unknown) => {
    const raw = String(row.getValue(id) ?? '');
    if (Array.isArray(value)) return value.includes(raw);
    if (typeof value !== 'string') return true;
    const label = id === 'status' ? (caseContinuationLabel(row.original,locale) ?? statusLabel(raw)) : id === 'priority' ? priorityLabel(raw) : typeLabel(raw);
    return normalize(`${raw} ${label}`).includes(normalize(value.trim()));
  };
  const columns: ColumnDef<ClaimRow>[] = [
    {
      id: "select",
      header: ({ table }) => (
        <Checkbox
          checked={table.getIsAllPageRowsSelected()}
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label={t('selectAll')}
        />
      ),
      cell: ({ row }) => (
        <Checkbox
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label={t('selectRow')}
        />
      ),
      enableSorting: false,
      enableHiding: false,
    },
    {
      accessorKey: "claimNumber",
      meta: { label: t('claimNumber') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('claimNumber')} />
      ),
      cell: ({ row }) => (
        <div className="font-medium">{row.original.claimNumber ?? "—"}</div>
      ),
    },
    {
      accessorKey: "memberName",
      meta: { label: t('member') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('member')} />
      ),
      cell: ({ row }) => {
        const claim = row.original;
        if (claim.memberName !== null) return <span className="truncate">{claim.memberName}</span>;
        // The triage queue shows what a case is, never whose: the absence is the design, not a missing value.
        return (
          <span className="text-sm text-gray-600">{claim.triageOnly ? t('triageQueue') : claim.memberWithheld ? t('anonymous') : '—'}</span>
        );
      },
    },
    {
      accessorKey: "claimType",
      meta: { label: t('type') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('type')} />
      ),
      cell: ({ row }) => (
        <span>{row.original.claimType === null ? "—" : typeLabel(row.original.claimType)}</span>
      ),
      filterFn: facetFilter,
    },
    {
      id: "status",
      accessorFn: claim => isFormalReferral(claim) ? claim.formalGrievanceStatus ?? "continuation_unavailable" : claim.status,
      meta: { label: t('status') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('status')} />
      ),
      cell: ({ row }) => {
        const status = isFormalReferral(row.original) ? row.original.formalGrievanceStatus ?? "continuation_unavailable" : row.original.status;
        return <Badge variant={statusVariant(status)}>{caseContinuationLabel(row.original,locale) ?? statusLabel(status)}</Badge>;
      },
      filterFn: facetFilter,
    },
    {
      accessorKey: "priority",
      meta: { label: t('priority') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('priority')} />
      ),
      cell: ({ row }) => {
        const priority = row.original.priority;
        return <Badge className={priorityColor[priority]}>{priorityLabel(priority)}</Badge>;
      },
      filterFn: facetFilter,
    },
    {
      accessorKey: "incidentDate",
      meta: { label: t('incidentDate') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('incidentDate')} />
      ),
      cell: ({ row }) => {
        const date = row.original.incidentDate;
        return date === null ? "—" : dateFormat.format(date);
      },
    },
    {
      accessorKey: "assignedToName",
      meta: { label: t('assignedTo') },
      header: t('assignedTo'),
      cell: ({ row }) => {
        const claim = row.original;
        if (!claim.assigned) return <span className="text-sm text-gray-600">{t('unassigned')}</span>;
        return (
          <div className="flex items-center gap-1">
            <User className="h-3 w-3 text-gray-400" />
            <span className="text-sm">{claim.assignedToName ?? t('assigned')}</span>
          </div>
        );
      },
    },
    {
      accessorKey: "createdAt",
      meta: { label: t('created') },
      header: ({ column }) => (
        <DataTableColumnHeader column={column} title={t('created')} />
      ),
      cell: ({ row }) => {
        return dateFormat.format(row.original.createdAt);
      },
    },
    {
      id: "actions",
      cell: ({ row }) => {
        const claim = row.original;

        return (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" className="h-8 w-8 p-0">
                <span className="sr-only">{t('openMenu')}</span>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>{t('actions')}</DropdownMenuLabel>
              <DropdownMenuSeparator />
              {onView && (
                <DropdownMenuItem onClick={() => onView(claim)}>
                  <Eye className="mr-2 h-4 w-4" />
                  {t('viewDetails')}
                </DropdownMenuItem>
              )}
              {!claim.triageOnly && verifiedContinuationId(claim) && <DropdownMenuItem asChild><Link href={`/${locale}/dashboard/grievances/${encodeURIComponent(verifiedContinuationId(claim)!)}`}>{locale.startsWith('fr') ? 'Ouvrir le grief formel' : 'Open formal grievance'}</Link></DropdownMenuItem>}
              {onEdit && !isFormalReferral(claim) && (
                <DropdownMenuItem onClick={() => onEdit(claim)}>
                  <Edit className="mr-2 h-4 w-4" />
                  {t('edit')}
                </DropdownMenuItem>
              )}
              {onStatusChange && !isFormalReferral(claim) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => onStatusChange(claim.claimId, "under_review")}
                  >
                    <Clock className="mr-2 h-4 w-4" />
                    {t('markReview')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => onStatusChange(claim.claimId, "resolved")}
                  >
                    <CheckCircle className="mr-2 h-4 w-4" />
                    {t('markResolved')}
                  </DropdownMenuItem>
                </>
              )}
              {onDelete && !isFormalReferral(claim) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    onClick={() => onDelete(claim)}
                    className="text-red-600"
                  >
                    <Trash className="mr-2 h-4 w-4" />
                    {t('delete')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        );
      },
    },
  ];

  return (
    <DataTableAdvanced
      columns={columns}
      data={data}
      searchKey="memberName"
      searchPlaceholder={t('searchMembers')}
      enableRowSelection
      enableColumnFilters
      enablePagination
      pageSize={10}
    />
  );
}

