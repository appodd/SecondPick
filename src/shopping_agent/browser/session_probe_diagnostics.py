"""In-memory resource evidence only; never fetch, persist HTML, or grant access."""
import hashlib
import hmac
from html.parser import HTMLParser
import secrets
from urllib.parse import urljoin, urlsplit, urlunsplit

# Stable within this service process, deliberately unlinkable across restarts.
# A public hash of a path containing an account ID would permit guessing IDs.
_KEY = secrets.token_bytes(32)
MAX_HTML_BYTES = 1024 * 1024
PUBLIC_HOSTS = {'www.goofish.com', 'g.alicdn.com', 'h5api.m.goofish.com'}


def reference_fingerprint(raw):
    """Private exact-reference comparison, including query but not fragment."""
    try:
        url = urlsplit(raw)
        identity = urlunsplit((url.scheme, url.netloc, url.path, url.query, ''))
        return hmac.new(_KEY, identity.encode(), hashlib.sha256).hexdigest()
    except Exception:
        return None


def resource_metadata(raw):
    try:
        url = urlsplit(raw)
        host = url.hostname or ''
        suffix = url.path.rsplit('/', 1)[-1].rsplit('.', 1)
        extension = '.' + suffix[-1].lower() if len(suffix) == 2 else ''
        if extension not in {'.js', '.css', '.mjs', '.json', '.png', '.jpg', '.svg', '.ico', '.woff', '.woff2'}:
            extension = '<other>'
        # No query, fragment, userinfo, or raw path ever leaves this function.
        identity = f'{url.scheme}://{host}:{url.port or ""}{url.path}'
        segments = url.path.split('/')[1:]
        template = [segment if segment in {'personal', 'assets', 'code', 'lib', 'app', 'h5'}
                    else '<segment>' for segment in segments[:8]]
        if len(segments) <= 8 and template and extension != '<other>':
            template[-1] = '<file>' + extension
        if len(segments) > 8:
            template.append('<more>')
        return dict(hostname=host if host in PUBLIC_HOSTS else '<redacted>',
                    hostname_fingerprint=hmac.new(_KEY, host.encode(), hashlib.sha256).hexdigest(),
                    path_template='/' + '/'.join(template),
                    extension=extension,
                    resource_fingerprint=hmac.new(_KEY, identity.encode(), hashlib.sha256).hexdigest(),
                    has_url_credentials=bool(url.username or url.password),
                    has_query='?' in raw.split('#', 1)[0], has_fragment='#' in raw)
    except Exception:
        return dict(hostname='<redacted>', extension='<other>')


class DocumentReferences(HTMLParser):
    """Only direct script/src and stylesheet/link references, never inline JS."""
    def __init__(self, base):
        super().__init__(convert_charrefs=True)
        self.base = base
        self.base_seen = False
        self.urls = []
        self.text = []
        self.ignored = 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag in {'script', 'style'}:
            self.ignored += 1
        if tag == 'base' and not self.base_seen and attrs.get('href'):
            self.base = urljoin(self.base, attrs['href'])
            self.base_seen = True
        if tag == 'script' and attrs.get('src'):
            self.urls.append((attrs['src'], 'script'))
        if tag == 'link' and 'stylesheet' in attrs.get('rel', '').lower().split() and attrs.get('href'):
            self.urls.append((attrs['href'], 'stylesheet'))

    def handle_endtag(self, tag):
        if tag in {'script', 'style'} and self.ignored:
            self.ignored -= 1

    def handle_data(self, data):
        if not self.ignored:
            self.text.append(data)

    def fingerprints(self):
        # Sets contain only keyed digests; referenced URLs never enter logs.
        return {(reference_fingerprint(urljoin(self.base, raw)), kind)
                for raw, kind in self.urls}
