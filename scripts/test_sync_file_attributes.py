import os
import tempfile
import unittest

from scripts.sync_file_attributes import hide_windows_file


class HideWindowsFileTest(unittest.TestCase):
    def test_unsupported_platform_does_not_change_or_create_files(self):
        if os.name == 'nt':
            self.skipTest('Windows attribute checks are covered by the Windows-specific test')
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'metadata.json')
            with open(path, 'w', encoding='utf-8') as output:
                output.write('{}')
            self.assertFalse(hide_windows_file(path))
            self.assertTrue(os.path.isfile(path))

    @unittest.skipUnless(os.name == 'nt', 'Windows file attributes are only available on Windows')
    def test_existing_file_becomes_hidden_and_repeated_calls_are_safe(self):
        import ctypes
        from ctypes import wintypes

        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, 'metadata.json')
            with open(path, 'w', encoding='utf-8') as output:
                output.write('{}')
            self.assertTrue(hide_windows_file(path))

            get_attributes = ctypes.WinDLL('kernel32', use_last_error=True).GetFileAttributesW
            get_attributes.argtypes = [wintypes.LPCWSTR]
            get_attributes.restype = wintypes.DWORD
            self.assertNotEqual(get_attributes(path) & 0x02, 0)
            self.assertTrue(hide_windows_file(path))


if __name__ == '__main__':
    unittest.main()
