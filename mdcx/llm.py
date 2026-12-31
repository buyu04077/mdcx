import asyncio
import re
from collections.abc import Callable

from aiolimiter import AsyncLimiter
from httpx import AsyncClient, Timeout
from openai import APIConnectionError, AsyncOpenAI
from openai.types.chat import ChatCompletionMessageParam


class LLMClient:
    def __init__(
        self,
        *,
        api_key: str,
        base_url: str,  # https://api.openai.com/v1
        proxy: str | None = None,
        timeout: Timeout,
        rate: tuple[float, float],
    ):
        self._api_key = api_key
        self._base_url = base_url
        self._proxy = proxy
        self._timeout = timeout
        self.client = AsyncOpenAI(
            api_key=api_key,
            base_url=base_url,
            http_client=AsyncClient(proxy=proxy, verify=False, timeout=timeout, follow_redirects=True),
            timeout=timeout,
        )
        self._direct_client: AsyncOpenAI | None = None
        self.limiter = AsyncLimiter(*rate)

    def _get_direct_client(self) -> AsyncOpenAI:
        if self._direct_client is None:
            self._direct_client = AsyncOpenAI(
                api_key=self._api_key,
                base_url=self._base_url,
                http_client=AsyncClient(proxy=None, verify=False, timeout=self._timeout, follow_redirects=True),
                timeout=self._timeout,
            )
        return self._direct_client

    async def ask(
        self,
        *,
        model: str,
        system_prompt: str,
        user_prompt: str,
        temperature: float = 0.8,
        max_try: int,
        log_fn: Callable[[str], None] = lambda _: None,
        extra_body: object | None = None,
    ) -> str | None:
        messages: list[ChatCompletionMessageParam] = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        wait = 1
        use_temperature = True
        async with self.limiter:
            for _ in range(max_try):
                req_kwargs: dict[str, object] = {
                    "model": model,
                    "messages": messages,
                    "extra_body": extra_body,
                }
                if use_temperature:
                    req_kwargs["temperature"] = temperature
                try:
                    chat = await self.client.chat.completions.create(**req_kwargs)  # type: ignore[arg-type]
                    break
                except APIConnectionError as e:
                    # 若配置了代理且连接失败（常见于国内自建/中转站被海外代理拦截），自动尝试直连一次
                    if self._proxy:
                        try:
                            chat = await self._get_direct_client().chat.completions.create(**req_kwargs)  # type: ignore[arg-type]
                            break
                        except Exception:
                            pass
                    cause = getattr(e, "__cause__", None)
                    detail = f"{e} ({type(cause).__name__}: {cause})" if cause else str(e)
                    log_fn(f"⚠️ LLM API 请求失败: {detail}, {wait}s 后重试")
                    await asyncio.sleep(wait)
                    wait *= 2
                except Exception as e:
                    if use_temperature and "temperature" in str(e).lower():
                        use_temperature = False
                        continue
                    log_fn(f"⚠️ LLM API 请求失败: {e}, {wait}s 后重试")
                    await asyncio.sleep(wait)
                    wait *= 2
            else:
                log_fn("❌ LLM API 请求失败, 已达最大重试次数\n")
                return None
        text = chat.choices[0].message.content
        if text:
            text = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL)
        return text
