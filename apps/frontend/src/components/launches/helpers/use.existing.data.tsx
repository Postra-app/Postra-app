import { createContext, FC, ReactNode, useContext } from 'react';
import { Post } from '@prisma/client';
const ExistingDataContext = createContext({
  integration: '',
  group: undefined as undefined | string,
  posts: [] as Post[],
  settings: {} as any,
  // A draft handed to the editor before it was ever saved (the assistant's
  // proposal): it has a group to save under, but nothing to delete yet.
  unsaved: undefined as undefined | boolean,
  // The other channels the post was saved with (group schedules).
  siblings: undefined as
    | undefined
    | {
        integration: string;
        group: string;
        posts: Post[];
        settings: any;
      }[],
});
export const ExistingDataContextProvider: FC<{
  children: ReactNode;
  value: any;
}> = ({ children, value }) => {
  return (
    <ExistingDataContext.Provider value={value}>
      {children}
    </ExistingDataContext.Provider>
  );
};
export const useExistingData = () => useContext(ExistingDataContext);
