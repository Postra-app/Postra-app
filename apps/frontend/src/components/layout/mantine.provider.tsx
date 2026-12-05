'use client';

import { FC, ReactNode, useEffect, useState } from 'react';
import { MantineProvider } from '@mantine/core';
import useCookie from 'react-use-cookie';
import { modeEmitter } from '@gitroom/frontend/components/layout/mode.component';

// Mantine 7 and later render through MantineProvider and their own CSS
// (Mantine 5 needed neither). Only the date picker and the customer
// autocomplete use it; the app's light/dark switch drives its colour scheme,
// so its dropdowns follow the rest of the page. The CSS is imported in its
// layered form (app/(app)/layout.tsx), so the app's own styles win wherever both
// set the same property.
export const PostraMantineProvider: FC<{ children: ReactNode }> = ({ children }) => {
  const [cookieMode] = useCookie('mode', 'dark');
  const [mode, setMode] = useState<'dark' | 'light'>(cookieMode === 'light' ? 'light' : 'dark');
  useEffect(() => {
    const onMode = (value: string) => setMode(value === 'light' ? 'light' : 'dark');
    modeEmitter.on('mode', onMode);
    return () => {
      modeEmitter.off('mode', onMode);
    };
  }, []);
  return <MantineProvider forceColorScheme={mode}>{children}</MantineProvider>;
};
