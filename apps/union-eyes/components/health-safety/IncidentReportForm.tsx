/**
 * Incident Report Form Component
 * 
 * Form for reporting an incident with:
 * - Multi-step validation
 * - Witness information
 * - Severity classification
 * - Location details
 * 
 * The form hands the typed report to its host, which saves it (see incident-payload.ts for how the fields reach the incidents route). It
 * keeps no draft and takes no attachments: nothing restores a draft and no route stores a file.
 * 
 * @module components/health-safety/IncidentReportForm
 */

"use client";

import * as React from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { useToast } from "@/components/ui/use-toast";
import { Calendar as CalendarIcon, Send } from "lucide-react";
import { format } from "date-fns";
import { frCA } from "date-fns/locale";
import { incidentFormCopy, type IncidentFormCopy } from "./incident-form-copy";
import { cn } from "@/lib/utils";

const createIncidentSchema = (copy: IncidentFormCopy) => z.object({
  incidentDate: z.date({
    error: copy.dateRequired,
  }),
  incidentTime: z.string().min(1, copy.timeRequired),
  location: z.string().min(1, copy.locationRequired),
  department: z.string().optional(),
  incidentType: z.string().min(1, copy.typeRequired),
  severity: z.enum(["minor", "major", "critical"], {
    error: copy.severityRequired,
  }),
  description: z.string().min(50, copy.descriptionMinimum),
  immediateCause: z.string().min(20, copy.causeMinimum),
  rootCause: z.string().optional(),
  injuriesOccurred: z.boolean().default(false),
  injuryDetails: z.string().optional(),
  witnessesPresent: z.boolean().default(false),
  witnessNames: z.string().optional(),
  witnessContacts: z.string().optional(),
  correctiveActions: z.string().optional(),
  preventiveMeasures: z.string().optional(),
  isAnonymous: z.boolean().default(false),
  reportedBy: z.string().optional(),
  reporterContact: z.string().optional(),
}).refine((data) => {
  if (!data.isAnonymous && (!data.reportedBy || data.reportedBy.length === 0)) {
    return false;
  }
  return true;
}, {
  message: copy.nameRequired,
  path: ["reportedBy"],
}).refine((data) => {
  if (!data.isAnonymous && (!data.reporterContact || data.reporterContact.length === 0)) {
    return false;
  }
  return true;
}, {
  message: copy.contactRequired,
  path: ["reporterContact"],
}).refine((data) => {
  if (data.injuriesOccurred && !data.injuryDetails) {
    return false;
  }
  return true;
}, {
  message: copy.injuryRequired,
  path: ["injuryDetails"],
}).refine((data) => {
  if (data.witnessesPresent && !data.witnessNames) {
    return false;
  }
  return true;
}, {
  message: copy.witnessRequired,
  path: ["witnessNames"],
});

export type IncidentFormData = z.infer<ReturnType<typeof createIncidentSchema>>;

export interface IncidentReportFormProps {
  locale?: string;
  initialData?: Partial<IncidentFormData>;
  /** Saves the report. It throws when the report is refused, so the form stays open with what was typed and shows the reason. */
  onSubmit: (data: IncidentFormData) => Promise<void>;
  onCancel?: () => void;
}

export function IncidentReportForm({
  initialData,
  onSubmit,
  onCancel,
  locale = 'en-CA'
}: IncidentReportFormProps) {
  const { toast } = useToast();
  const copy = incidentFormCopy(locale);
  const dateLocale = locale.startsWith('fr') ? frCA : undefined;
  const incidentSchema = React.useMemo(() => createIncidentSchema(copy), [copy]);
  const [isSubmitting, setIsSubmitting] = React.useState(false);

  const form = useForm<IncidentFormData>({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    resolver: zodResolver(incidentSchema) as any,
    defaultValues: initialData || {
      incidentTime: "",
      location: "",
      department: "",
      incidentType: "",
      description: "",
      immediateCause: "",
      rootCause: "",
      injuriesOccurred: false,
      injuryDetails: "",
      witnessesPresent: false,
      witnessNames: "",
      witnessContacts: "",
      correctiveActions: "",
      preventiveMeasures: "",
      isAnonymous: false,
      reportedBy: "",
      reporterContact: "",
    },
  });

  React.useEffect(() => {
    if (Object.keys(form.formState.errors).length > 0) void form.trigger();
  }, [copy, form]);

  const fieldAccessibility = (name: keyof IncidentFormData) => ({
    "aria-invalid": Boolean(form.formState.errors[name]),
    "aria-describedby": form.formState.errors[name] ? `${name}-error` : undefined,
  });

  async function handleSubmit(data: IncidentFormData) {
    setIsSubmitting(true);
    try {
      await onSubmit(data);
    } catch (error) {
      toast({
        title: copy.error,
        description: error instanceof Error && error.message !== "" ? error.message : copy.failed,
        variant: "destructive"
      });
    } finally {
      setIsSubmitting(false);
    }
  }

  const injuriesOccurred = form.watch("injuriesOccurred");
  const witnessesPresent = form.watch("witnessesPresent");
  const isAnonymous = form.watch("isAnonymous");

  return (
    <form onSubmit={form.handleSubmit(handleSubmit)} className="space-y-6">
      {/* Basic Information */}
      <Card>
        <CardHeader>
          <CardTitle>{copy.details}</CardTitle>
          <CardDescription>
            {copy.introduction}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 md:grid-cols-2">
            {/* Incident Date */}
            <div className="space-y-2">
              <Label htmlFor="incidentDate">{copy.date}</Label>
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    id="incidentDate"
                    {...fieldAccessibility("incidentDate")}
                    type="button"
                    variant="outline"
                    className={cn(
                      "w-full justify-start text-left font-normal",
                      !form.watch("incidentDate") && "text-muted-foreground"
                    )}
                  >
                    <CalendarIcon className="mr-2 h-4 w-4" />
                    {form.watch("incidentDate") 
                      ? format(form.watch("incidentDate"), "PPP", { locale: dateLocale })
                      : copy.selectDate}
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-auto p-0">
                  <Calendar
                    mode="single"
                    locale={dateLocale}
                    defaultMonth={form.watch("incidentDate")}
                    labels={dateLocale ? {
                      labelPrevious: () => copy.previousMonth,
                      labelNext: () => copy.nextMonth,
                      labelDayButton: (date, modifiers) => [format(date, "PPPP", { locale: dateLocale }), modifiers.today ? copy.today : "", modifiers.selected ? copy.selected : ""].filter(Boolean).join(", "),
                    } : undefined}
                    selected={form.watch("incidentDate")}
                    onSelect={(date) => form.setValue("incidentDate", date as Date)}
                    initialFocus
                  />
                </PopoverContent>
              </Popover>
              {form.formState.errors.incidentDate && (
                <p id="incidentDate-error" className="text-sm text-red-600">{form.formState.errors.incidentDate.message}</p>
              )}
            </div>

            {/* Incident Time */}
            <div className="space-y-2">
              <Label htmlFor="incidentTime">{copy.time}</Label>
              <Input
                id="incidentTime"
                {...fieldAccessibility("incidentTime")}
                type="time"
                {...form.register("incidentTime")}
              />
              {form.formState.errors.incidentTime && (
                <p id="incidentTime-error" className="text-sm text-red-600">{form.formState.errors.incidentTime.message}</p>
              )}
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {/* Location */}
            <div className="space-y-2">
              <Label htmlFor="location">{copy.location}</Label>
              <Input
                id="location"
                {...fieldAccessibility("location")}
                placeholder={copy.locationHint}
                {...form.register("location")}
              />
              {form.formState.errors.location && (
                <p id="location-error" className="text-sm text-red-600">{form.formState.errors.location.message}</p>
              )}
            </div>

            {/* Department */}
            <div className="space-y-2">
              <Label htmlFor="department">{copy.department}</Label>
              <Input
                id="department"
                placeholder={copy.departmentHint}
                {...form.register("department")}
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            {/* Incident Type */}
            <div className="space-y-2">
              <Label htmlFor="incidentType">{copy.type}</Label>
              <Select value={form.watch("incidentType")} onValueChange={(value) => form.setValue("incidentType", value)}>
                <SelectTrigger id="incidentType" {...fieldAccessibility("incidentType")} >
                  <SelectValue placeholder={copy.selectType} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="injury">{copy.injury}</SelectItem>
                  <SelectItem value="near_miss">{copy.nearMiss}</SelectItem>
                  <SelectItem value="property_damage">{copy.propertyDamage}</SelectItem>
                  <SelectItem value="equipment_failure">{copy.equipmentFailure}</SelectItem>
                  <SelectItem value="chemical_spill">{copy.chemicalSpill}</SelectItem>
                  <SelectItem value="fire">{copy.fire}</SelectItem>
                  <SelectItem value="other">{copy.other}</SelectItem>
                </SelectContent>
              </Select>
              {form.formState.errors.incidentType && (
                <p id="incidentType-error" className="text-sm text-red-600">{form.formState.errors.incidentType.message}</p>
              )}
            </div>

            {/* Severity */}
            <div className="space-y-2">
              <Label htmlFor="severity">{copy.severity}</Label>
              <Select value={form.watch("severity")} onValueChange={(value) => form.setValue("severity", value as "minor" | "major" | "critical")}>
                <SelectTrigger id="severity" {...fieldAccessibility("severity")} >
                  <SelectValue placeholder={copy.selectSeverity} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="minor">{copy.minor}</SelectItem>
                  <SelectItem value="major">{copy.major}</SelectItem>
                  <SelectItem value="critical">{copy.critical}</SelectItem>
                </SelectContent>
              </Select>
              {form.formState.errors.severity && (
                <p id="severity-error" className="text-sm text-red-600">{form.formState.errors.severity.message}</p>
              )}
            </div>
          </div>

          {/* Description */}
          <div className="space-y-2">
            <Label htmlFor="description">{copy.description}</Label>
            <Textarea
              id="description"
                {...fieldAccessibility("description")}
              placeholder={copy.descriptionHint}
              rows={4}
              {...form.register("description")}
            />
            <p className="text-xs text-muted-foreground">
              {copy.minimum}
            </p>
            {form.formState.errors.description && (
              <p id="description-error" className="text-sm text-red-600">{form.formState.errors.description.message}</p>
            )}
          </div>

          {/* Immediate Cause */}
          <div className="space-y-2">
            <Label htmlFor="immediateCause">{copy.cause}</Label>
            <Textarea
              id="immediateCause"
                {...fieldAccessibility("immediateCause")}
              placeholder={copy.causeHint}
              rows={3}
              {...form.register("immediateCause")}
            />
            {form.formState.errors.immediateCause && (
              <p id="immediateCause-error" className="text-sm text-red-600">{form.formState.errors.immediateCause.message}</p>
            )}
          </div>

          {/* Root Cause */}
          <div className="space-y-2">
            <Label htmlFor="rootCause">{copy.rootCause}</Label>
            <Textarea
              id="rootCause"
              placeholder={copy.rootCauseHint}
              rows={3}
              {...form.register("rootCause")}
            />
          </div>
        </CardContent>
      </Card>

      {/* Injuries & Witnesses */}
      <Card>
        <CardHeader>
          <CardTitle>{copy.additional}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Injuries */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <Checkbox
                id="injuriesOccurred"
                checked={injuriesOccurred}
                onCheckedChange={(checked) => form.setValue("injuriesOccurred", checked as boolean)}
              />
              <Label htmlFor="injuriesOccurred" className="cursor-pointer">
                {copy.injuries}
              </Label>
            </div>

            {injuriesOccurred && (
              <div className="space-y-2 ml-6">
                <Label htmlFor="injuryDetails">{copy.injuryDetails}</Label>
                <Textarea
                  id="injuryDetails"
                {...fieldAccessibility("injuryDetails")}
                  placeholder={copy.injuryHint}
                  rows={3}
                  {...form.register("injuryDetails")}
                />
                {form.formState.errors.injuryDetails && (
                  <p id="injuryDetails-error" className="text-sm text-red-600">{form.formState.errors.injuryDetails.message}</p>
                )}
              </div>
            )}
          </div>

          {/* Witnesses */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <Checkbox
                id="witnessesPresent"
                checked={witnessesPresent}
                onCheckedChange={(checked) => form.setValue("witnessesPresent", checked as boolean)}
              />
              <Label htmlFor="witnessesPresent" className="cursor-pointer">
                {copy.witnesses}
              </Label>
            </div>

            {witnessesPresent && (
              <div className="space-y-4 ml-6">
                <div className="space-y-2">
                  <Label htmlFor="witnessNames">{copy.witnessNames}</Label>
                  <Textarea
                    id="witnessNames"
                {...fieldAccessibility("witnessNames")}
                    placeholder={copy.witnessNamesHint}
                    rows={2}
                    {...form.register("witnessNames")}
                  />
                  {form.formState.errors.witnessNames && (
                    <p id="witnessNames-error" className="text-sm text-red-600">{form.formState.errors.witnessNames.message}</p>
                  )}
                </div>

                <div className="space-y-2">
                  <Label htmlFor="witnessContacts">{copy.witnessContacts}</Label>
                  <Textarea
                    id="witnessContacts"
                    placeholder={copy.witnessContactsHint}
                    rows={2}
                    {...form.register("witnessContacts")}
                  />
                </div>
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Actions & Prevention */}
      <Card>
        <CardHeader>
          <CardTitle>{copy.actions}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="correctiveActions">{copy.immediateActions}</Label>
            <Textarea
              id="correctiveActions"
              placeholder={copy.immediateActionsHint}
              rows={3}
              {...form.register("correctiveActions")}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="preventiveMeasures">{copy.prevention}</Label>
            <Textarea
              id="preventiveMeasures"
              placeholder={copy.preventionHint}
              rows={3}
              {...form.register("preventiveMeasures")}
            />
          </div>
        </CardContent>
      </Card>

      {/* Reporter Information */}
      <Card>
        <CardHeader>
          <CardTitle>{copy.reporter}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Anonymous Reporting Toggle */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2">
              <Checkbox
                id="isAnonymous"
                checked={isAnonymous}
                onCheckedChange={(checked) => {
                  form.setValue("isAnonymous", checked as boolean);
                  if (checked) {
                    form.setValue("reportedBy", "");
                    form.setValue("reporterContact", "");
                  }
                }}
              />
              <Label htmlFor="isAnonymous" className="cursor-pointer">
                {copy.anonymous}
              </Label>
            </div>
            {isAnonymous && (
              <p className="text-sm text-muted-foreground ml-6">
                {copy.anonymousLimits}
              </p>
            )}
          </div>

          {!isAnonymous && (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="reportedBy">{copy.name}</Label>
                <Input
                  id="reportedBy"
                {...fieldAccessibility("reportedBy")}
                  placeholder={copy.nameHint}
                  {...form.register("reportedBy")}
                />
                {form.formState.errors.reportedBy && (
                  <p id="reportedBy-error" className="text-sm text-red-600">{form.formState.errors.reportedBy.message}</p>
                )}
              </div>

              <div className="space-y-2">
                <Label htmlFor="reporterContact">{copy.contact}</Label>
                <Input
                  id="reporterContact"
                {...fieldAccessibility("reporterContact")}
                  placeholder={copy.contactHint}
                  {...form.register("reporterContact")}
                />
                {form.formState.errors.reporterContact && (
                  <p id="reporterContact-error" className="text-sm text-red-600">{form.formState.errors.reporterContact.message}</p>
                )}
              </div>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Form Actions */}
      <div className="flex flex-wrap gap-2 justify-end">
        {onCancel && (
          <Button type="button" variant="outline" onClick={onCancel}>
            {copy.cancel}
          </Button>
        )}
        <Button type="submit" disabled={isSubmitting}>
          <Send className="h-4 w-4 mr-2" />
          {isSubmitting ? copy.submitting : copy.submit}
        </Button>
      </div>
    </form>
  );
}
