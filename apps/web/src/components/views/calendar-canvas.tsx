/**
 * FullCalendar (v7) month and list views over a date field. Browser-only: loaded lazily by
 * `calendar-view.tsx`, so neither the library nor its CSS runs during SSR.
 */
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import listPlugin from "@fullcalendar/react/list";
import classicThemePlugin from "@fullcalendar/react/themes/classic";

import "@fullcalendar/react/skeleton.css";
import "@fullcalendar/react/themes/classic/theme.css";
import "./calendar.css";

import type { CalendarEvent } from "@/lib/views";

export default function CalendarCanvas({
  events,
  onOpen,
  onMove,
}: {
  events: CalendarEvent[];
  onOpen: (id: string) => void;
  /** An event dropped on another day; `revert` puts it back if the save fails. */
  onMove: (id: string, start: Date, revert: () => void) => void;
}) {
  return (
    <div className="scrapbook-calendar">
      <FullCalendar
        plugins={[dayGridPlugin, listPlugin, interactionPlugin, classicThemePlugin]}
        initialView="dayGridMonth"
        headerToolbar={{ start: "prev,next today", center: "title", end: "dayGridMonth,listMonth" }}
        height="auto"
        firstDay={1}
        dayMaxEvents={4}
        events={events}
        editable
        eventDurationEditable={false}
        eventClick={(info) => {
          info.jsEvent.preventDefault();
          onOpen(info.event.id);
        }}
        eventDrop={(info) => {
          if (!info.event.start) return info.revert();
          onMove(info.event.id, info.event.start, info.revert);
        }}
      />
    </div>
  );
}
