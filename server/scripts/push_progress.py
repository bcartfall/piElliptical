#!/usr/bin/env python3
"""Set the resume position of a video on the signed-in YouTube account.

The official Data API cannot do this. This reuses yt-dlp's extractor to get the
account's playback-tracking URLs, then reports `position` to them (yt-dlp's own
--mark-watched always reports the end of the video).

Usage: push_progress.py VIDEO_ID SECONDS COOKIES_FILE
"""
import random
import string
import sys
import urllib.parse

import yt_dlp
from yt_dlp.extractor.youtube import YoutubeIE
from yt_dlp.utils import traverse_obj

video_id, position, cookies = sys.argv[1], float(sys.argv[2]), sys.argv[3]
sent = []


def report_position(self, video_id, player_responses):
    # yt-dlp calls this for any cookie file; a signed-out one would "succeed" and record nothing.
    if not self.is_authenticated:
        raise RuntimeError('The YouTube cookies are signed out. Upload a fresh cookies.txt in Settings.')
    cpn = ''.join(random.choices(string.ascii_letters + string.digits + '-_', k=16))
    for key in ('videostatsPlaybackUrl', 'videostatsWatchtimeUrl'):
        url = traverse_obj(player_responses, (..., 'playbackTracking', key, 'baseUrl'), get_all=False)
        if not url:
            raise RuntimeError('YouTube returned no tracking URL; are the cookies still signed in?')
        parsed = urllib.parse.urlparse(url)
        query = urllib.parse.parse_qs(parsed.query)
        length = float((query.get('len') or [position + 1])[0])
        at = f'{max(0.0, min(position, length - 1)):.3f}'
        query.update({'ver': ['2'], 'cpn': [cpn], 'cmt': [at], 'el': ['detailpage']})
        if key == 'videostatsWatchtimeUrl':
            query.update({'st': ['0'], 'et': [at]})
        url = urllib.parse.urlunparse(parsed._replace(query=urllib.parse.urlencode(query, True)))
        self._download_webpage(url, video_id, 'Reporting position', fatal=True)
    sent.append(video_id)


YoutubeIE._mark_watched = report_position

options = {
    'cookiefile': cookies,
    'mark_watched': True,
    'skip_download': True,
    'ignore_no_formats_error': True,
    'quiet': True,
    'no_warnings': True,
    'js_runtimes': {'node': {}},
}
try:
    with yt_dlp.YoutubeDL(options) as ydl:
        ydl.extract_info(f'https://www.youtube.com/watch?v={video_id}', download=False, process=False)
except Exception as error:  # the server shows the last line of stderr to the user
    sys.exit(' '.join(str(error).split())[:250])

if not sent:
    sys.exit('Position was not reported; the YouTube cookies are probably signed out.')
