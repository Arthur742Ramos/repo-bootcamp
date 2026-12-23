/**
 * Keep Windows from starting programs that a repository brings along.
 *
 * Windows looks for a program such as `git` in the working directory before it
 * looks in PATH, and many commands here run git inside the analyzed repository.
 * This variable, read by Windows itself, limits the search to PATH. Import this
 * module from every module that starts a program by name.
 */
if (process.platform === "win32") process.env.NoDefaultCurrentDirectoryInExePath = "1";

export {};
