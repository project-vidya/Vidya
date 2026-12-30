import { get, startsFromClasses } from "@vidya/shared";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect } from "expo-router";
import { useCallback } from "react";
import { api } from "./api";
import { useMe, uses } from "./session";

// What the pages of the classes share. All their queries begin with "classes"

/** A lesson, a save or a message changes them, so they are asked for again after a moment */
const FRESH = 5_000;

/** The classes somebody can open, with what goes on there today. */
export const useClasses = () =>
  useQuery({ queryKey: ["classes", "all"], queryFn: () => get(api.GET("/api/v1/me/classes")), enabled: startsFromClasses(useMe()), staleTime: FRESH });

export const useFeed = (id: number) =>
  useInfiniteQuery({
    queryKey: ["classes", "feed", id],
    queryFn: ({ pageParam }) => get(api.GET("/api/v1/sections/{id}/activity", { params: { path: { id }, query: { before: pageParam } } })),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => (last.more ? last.rows.at(-1)?.key : undefined),
    staleTime: FRESH,
  });

/** Coming back to a page that stayed open below another one: what was done there shows. */
export function useFreshClasses() {
  const client = useQueryClient();
  useFocusEffect(useCallback(() => {
    for (const queryKey of [["classes"], ["timetable"]]) void client.refetchQueries({ queryKey, type: "active", stale: true }, { cancelRefetch: false });
  }, [client]));
}

type Whose = { student?: number; section?: number };
/** The week of a child or of a section, or without both the own lessons of a teacher */
export const useWeek = (of: Whose, enabled: boolean) =>
  useQuery({ queryKey: ["timetable", of], queryFn: () => get(api.GET("/api/v1/me/timetable", { params: { query: of } })), enabled });

/** Everybody may look at it. Without the part there is none, and nothing is closed */
export const useCalendar = () =>
  useQuery({ queryKey: ["calendar", "whole"], queryFn: () => get(api.GET("/api/v1/calendar")), enabled: uses(useMe(), "CALENDAR") });
