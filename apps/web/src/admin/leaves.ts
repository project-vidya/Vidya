import type { LeaveStatus } from "@vidya/shared";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { get, school, type Schema } from "@/api";
import { orNothing } from "./session";

// What the pages about staff leave ask the server. All their queries begin with "staff-leave"

export type LeaveRow = Schema["StaffLeaveRow"];
type Query = { status?: LeaveStatus; from?: string; to?: string; page?: number; size?: number };

export const loadLeaves = (off: boolean, query: Query) =>
  get(school.GET("/api/v1/staff-leaves", { params: { query } })).catch(orNothing<Schema["Page_StaffLeaveRow"]>(off, { rows: [], total: 0 }));

/** `on`: in the school year of this day. Without it, or when there is none, in the current one. */
export const useLeaveDays = (userId: number, on?: string) =>
  useQuery({
    queryKey: ["admin", "staff-leave", "days", userId, on ?? "now"], queryFn: () => get(school.GET("/api/v1/staff/{user_id}/leave-days", { params: { path: { user_id: userId }, query: { on } } })),
    // What was chosen from the list stays while the day changes
    placeholderData: keepPreviousData,
  });
