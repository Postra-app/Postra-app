import { FC, MouseEvent, useCallback, useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { DatePicker as MantineDatePicker, TimePicker } from '@mantine/dates';
import { useClickOutside } from '@mantine/hooks';
import { Button } from '@gitroom/frontend/components/ui/button';
import { isUSCitizen } from './isuscitizen.utils';
import { useT } from '@gitroom/react/translation/get.transation.service.client';
import {
  fromPicker,
  toPickerDay,
  toPickerTime,
} from '@gitroom/frontend/components/layout/set.timezone';
import { CalendarIcon } from '@gitroom/frontend/components/ui/icons';

const keepSelection = (event: MouseEvent<HTMLInputElement>) =>
  event.preventDefault();

export const DatePicker: FC<{
  date: dayjs.Dayjs;
  onChange: (day: dayjs.Dayjs) => void;
}> = (props) => {
  const { date, onChange } = props;
  const [open, setOpen] = useState(false);
  const t = useT();

  const changeShow = useCallback(() => {
    setOpen((prev) => !prev);
  }, []);
  const ref = useClickOutside<HTMLDivElement>(() => {
    setOpen(false);
  });
  // Escape closes it like any other popup; only the Close button and a click
  // outside used to.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [open]);
  // The pickers speak wall-clock strings ('YYYY-MM-DD', 'HH:mm'), read and
  // written in the user's timezone: no machine-local Date in between.
  const changeDay = useCallback(
    (day: string | null) => {
      if (!day) return;
      onChange(fromPicker(day, date.format('HH:mm:ss')));
    },
    [date, onChange]
  );
  const changeTime = useCallback(
    (time: string) => {
      // Called once every shown field is filled; '' while one is empty.
      if (!time) return;
      onChange(fromPicker(toPickerDay(date), time));
    },
    [date, onChange]
  );
  return (
    <div
      className="border border-newTextColor/10 rounded-[8px] flex relative h-[44px] text-[15px] font-semibold ml-[7px] select-none flex-1"
      ref={ref}
    >
      {/* A button, so the publish date can be changed from the keyboard; it
          was a div that only a mouse could open. */}
      <button
        type="button"
        onClick={changeShow}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${t('publish_date', 'Publish date')}: ${date.format(
          isUSCitizen() ? 'MM/DD/YYYY hh:mm A' : 'DD/MM/YYYY HH:mm'
        )}`}
        className="px-[16px] w-full h-full justify-center flex gap-[8px] items-center cursor-pointer"
      >
        <CalendarIcon />
        <span>
          {date.format(isUSCitizen() ? 'MM/DD/YYYY hh:mm A' : 'DD/MM/YYYY HH:mm')}
        </span>
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={t('publish_date', 'Publish date')}
          className="animate-fadeIn absolute bottom-full mb-[16px] inset-s-[50%] translate-x-[-50%] phone:fixed phone:bottom-[88px]! phone:mb-0! bg-sixth border border-tableBorder text-textColor rounded-[16px] z-300 p-[16px] flex flex-col"
        >
          <MantineDatePicker
            value={toPickerDay(date)}
            defaultDate={toPickerDay(date)}
            onChange={changeDay}
            classNames={{
              day: 'hover:bg-seventh !text-textColor [&[data-weekend]:not([data-selected])]:!text-customColor28 [&[data-outside]:not([data-selected])]:text-gray! data-selected:text-white! data-selected:bg-seventh! data-selected:outline-hidden!',
              calendarHeaderControl: 'text-textColor hover:bg-third',
              calendarHeaderLevel: 'text-textColor hover:bg-third',
            }}
          />
          <TimePicker
            value={toPickerTime(date)}
            onChange={changeTime}
            // Same 12/24 h as the date shown above it (upstream 80d527b4).
            format={isUSCitizen() ? '12h' : '24h'}
            // Mantine selects a field's two digits on focus and click, so the
            // next keys replace them. Safari (WebKit) then lets the mouseup put
            // the caret where the pointer was, so "1435" typed after a click
            // in "06" became 16:05. Keeping the mouseup's default off keeps the
            // selection; Mantine 9.9.0 still behaves the same.
            hoursInputProps={{ onMouseUp: keepSelection }}
            minutesInputProps={{ onMouseUp: keepSelection }}
            label={t('pick_time', 'Pick time')}
            classNames={{
              label: 'text-textColor py-[12px]',
              input:
                'bg-sixth h-[40px] border border-tableBorder text-textColor rounded-[4px] outline-hidden',
            }}
          />
          <Button className="mt-[12px]" onClick={changeShow}>
            {t('close', 'Close')}
          </Button>
        </div>
      )}
    </div>
  );
};
