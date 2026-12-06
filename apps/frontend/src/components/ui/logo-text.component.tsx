import React from 'react';
import Image from 'next/image';

// `compact`: in a header beside icons, where the full size left the icons
// 22px each on a phone.
export const LogoTextComponent = ({ compact }: { compact?: boolean }) => {
  return (
    <div className={compact ? 'flex justify-start' : 'flex w-full justify-center'}>
      <Image
        src="/logon3obackground-clean.webp"
        alt="Postra"
        width={594}
        height={582}
        priority
        className={
          compact
            ? 'h-auto w-[52px] phone:w-[44px]'
            : 'h-auto w-[92px] sm:w-[104px] phone:w-[64px]'
        }
      />
    </div>
  );
};
