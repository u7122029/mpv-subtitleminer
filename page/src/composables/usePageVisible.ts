import { onBeforeUnmount, onMounted, readonly, ref, type Ref } from 'vue'

/**
 * Whether the page's tab is visible: false while it's a background tab or the browser is
 * minimised, so polling and animation can stop until it's looked at again.
 */
export function usePageVisible(): Readonly<Ref<boolean>> {
  const visible = ref(typeof document === 'undefined' || !document.hidden)
  const update = () => {
    visible.value = !document.hidden
  }
  onMounted(() => {
    update()
    document.addEventListener('visibilitychange', update)
  })
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', update))
  return readonly(visible)
}
